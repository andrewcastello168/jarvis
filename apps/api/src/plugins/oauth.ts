import { createHash, randomBytes, randomUUID } from 'node:crypto';
import type { Knex } from 'knex';
import { z } from 'zod';
import type { Config } from '../config.js';
import { outbound } from '../discovery/http.js';
import { ApiError } from '../http.js';
import { type Call, type Connection, type PluginAdapter, tools } from './contracts.js';
import { liveItem, label, mutate } from './live-items.js';
import { fingerprint, open, seal } from './crypto.js';

const hash = (text: string) => createHash('sha256').update(text).digest('base64url');
const nonce = () => randomBytes(32).toString('base64url');
const token = z
  .string()
  .min(16)
  .max(4096)
  .regex(/^[!-~]+$/);
const grant = z.object({
  access_token: token,
  refresh_token: token.optional(),
  token_type: z.literal('Bearer'),
  scope: z.string().max(100),
  expires_in: z.number().int().min(1).max(600),
});
const stored = z.object({
  access: token,
  refresh: token.optional(),
  until: z.number(),
  scopes: z.array(z.string()).default(['items:read']),
});
const failure = () => new ApiError(409, 'PLUGIN_CONNECTION', 'Link Lapse again from Integrations.');
export class GrantExpired extends Error {}
type Settings = NonNullable<Config['plugins']['oauth']>;

// Public metadata only. No client secret, account or access token is needed.
export async function checkLapseIssuer(origin: string, send = outbound.issuerRequest) {
  const { status, data } = await send(origin, '/.well-known/oauth-authorization-server', AbortSignal.timeout(4000));
  const ok = (
    status === 200 &&
    z
      .object({
        issuer: z.literal(origin),
        authorization_response_iss_parameter_supported: z.literal(true),
        revocation_endpoint: z.literal(origin + '/oauth/revoke'),
        authorization_endpoint: z.literal(origin + '/oauth/authorize'),
        token_endpoint: z.literal(origin + '/oauth/token'),
        code_challenge_methods_supported: z.array(z.string()).refine((a) => a.includes('S256')),
        scopes_supported: z.array(z.string()).refine((a) => a.includes('items:read')),
      })
      .safeParse(data).success
  );
  return { status, ok };
}

export class LapseOAuth implements PluginAdapter {
  readonly mode = 'live';
  readonly slug = 'lapse';
  constructor(
    private readonly settings: Settings,
    private readonly key: Buffer,
    private readonly send = outbound.issuerRequest,
  ) {}

  private binding(id: string, user: string) {
    return [this.settings.origin, this.settings.client, this.settings.redirect, user, id].join('|');
  }

  async health() {
    return (await checkLapseIssuer(this.settings.origin, this.send)).ok;
  }

  permits(row: Connection, scope: string) {
    try {
      const credentials = stored.parse(
        open(this.key, this.binding(row.id, row.user_id), row.credential_ciphertext!),
      );
      return credentials.scopes.includes(scope === 'items:renew' ? 'items:update' : scope);
    } catch {
      return false;
    }
  }

  async start(tx: Knex.Transaction, user: string, plugin: string, requested: string[] = []) {
    const scopes = [...new Set(['items:read', ...requested])];
    if (scopes.some((value) => !['items:read', 'items:create', 'items:update', 'items:delete'].includes(value)))
      throw failure();
    const state = nonce(),
      verifier = nonce();
    const state_hash = hash(state);
    const { origin, client, redirect } = this.settings;
    await tx('jarvis_plugin_oauth')
      .insert({
        user_id: user,
        plugin_id: plugin,
        state_hash,
        verifier: seal(this.key, this.binding(state_hash, user), { verifier, scopes }),
        expires_at: new Date(Date.now() + 300000),
      })
      .onConflict(['user_id', 'plugin_id'])
      .merge();
    const params = new URLSearchParams({
      response_type: 'code',
      resource: 'urn:lapse:integrations:v1',
      client_id: client,
      redirect_uri: redirect,
      scope: scopes.join(' '),
      state,
      code_challenge: hash(verifier),
      code_challenge_method: 'S256',
    });
    return { authorizationUrl: origin + '/oauth/authorize?' + params };
  }

  private get basic() {
    return Buffer.from(this.settings.client + ':' + this.settings.secret).toString('base64');
  }

  private async exchange(values: Record<string, string>, signal: AbortSignal, scopes: string[]) {
    const { origin } = this.settings;
    const response = await this.send(
      origin,
      '/oauth/token',
      signal,
      undefined,
      new URLSearchParams(values),
      this.basic,
    );
    if ([400, 401, 403].includes(response.status)) throw new GrantExpired();
    if (response.status !== 200) throw failure();
    const issued = grant.parse(response.data);
    if (issued.scope.split(' ').sort().join(' ') !== [...scopes].sort().join(' ')) throw new GrantExpired();
    const identity = await this.send(origin, '/integrations/v1/identity', signal, issued.access_token);
    if (identity.status !== 200) throw new GrantExpired();
    const { subject: sub } = z
      .object({
        issuer: z.literal(origin),
        subject: z.string().min(1).max(256),
      })
      .parse(identity.data);
    return {
      subject: fingerprint(this.key, [origin, sub]),
      credentials: {
        scopes,
        access: issued.access_token,
        refresh: issued.refresh_token,
        until: Date.now() + issued.expires_in * 1000,
      },
    };
  }

  async callback(db: Knex, state: string, code?: string, issuer?: string) {
    // Consume even denied/failed exchanges. A network failure must never restore a code.
    const state_hash = hash(state);
    const target = await db('jarvis_plugin_oauth').where({ state_hash }).first('user_id');
    if (!target) return false;
    const user = target.user_id;
    // Use the same lock order as connect and disconnect. A callback overtaken by
    // disconnect or by a newer challenge must never recreate an old connection.
    return db.transaction(async (outer) => {
      const owner = await outer('jarvis_users').where({ id: user, status: 'active' }).forUpdate().first('id');
      const [pending] = await outer('jarvis_plugin_oauth')
        .where({ state_hash, user_id: user })
        .delete()
        .returning('*');
      if (issuer !== this.settings.origin || !owner || !pending || !code || +pending.expires_at <= Date.now())
        return false;
      if (
        !(await outer('jarvis_plugins')
          .where({ id: pending.plugin_id, slug: 'lapse', status: 'approved' })
          .forShare()
          .first('id'))
      )
        return false;
      return outer
        .transaction(async (tx) => {
          const challenge = open(this.key, this.binding(state_hash, user), pending.verifier);
          const { verifier, scopes } =
            typeof challenge === 'string'
              ? { verifier: challenge, scopes: ['items:read'] }
              : z.object({ verifier: z.string(), scopes: z.array(z.string()) }).parse(challenge);
          const { subject, credentials } = await this.exchange(
            {
              grant_type: 'authorization_code',
              code,
              code_verifier: verifier,
              redirect_uri: this.settings.redirect,
            },
            AbortSignal.timeout(6000),
            scopes,
          );
          const id = randomUUID(),
            now = new Date();
          await tx('jarvis_plugin_connections').insert({
            id,
            user_id: user,
            plugin_id: pending.plugin_id,
            mode: 'live',
            external_identity: subject,
            credential_ciphertext: seal(this.key, this.binding(id, user), credentials),
            verified_at: now,
            expires_at: new Date(credentials.refresh ? Date.now() + 30 * 86400000 : credentials.until),
          });
          const local = scopes.includes('items:update') ? [...scopes, 'items:renew'] : scopes;
          await tx('jarvis_plugin_permissions').insert(
            local.map((scope) => ({
              user_id: user,
              connection_id: id,
              scope,
              policy: 'lapse-v3',
              granted_at: now,
            })),
          );
          await tx('jarvis_plugin_audit').insert({
            user_id: user,
            connection_id: id,
            tool: 'connection',
            outcome: 'connected',
            created_at: now,
          });
          return true;
        })
        .catch(() => false);
    });
  }

  async revoke(row: Connection) {
    const credentials = stored.parse(
      open(this.key, this.binding(row.id, row.user_id), row.credential_ciphertext!),
    );
    const result = await this.send(
      this.settings.origin,
      '/oauth/revoke',
      AbortSignal.timeout(3000),
      undefined,
      new URLSearchParams({ token: credentials.refresh ?? credentials.access }),
      this.basic,
    );
    if (result.status !== 200) throw failure();
  }

  private async categoryId(name: 'subscriptions' | 'documents', access: string, signal: AbortSignal) {
    const params = new URLSearchParams({ kind: 'EXPIRATION' });
    const term = name === 'subscriptions' ? /^(subscriptions?|langganan)$/i : /^(documents?|dokumen)$/i;
    const matches: number[] = [];
    const page = z.object({
      items: z.array(z.object({ id: z.number().int().positive(), name: z.string().max(240) })).max(20),
      nextCursor: z
        .string()
        .regex(/^\d{1,10}$/)
        .nullable(),
    });
    for (let i = 0; i < 8; i++) {
      const res = await this.send(this.settings.origin, '/integrations/v1/categories?' + params, signal, access);
      if ([401, 403].includes(res.status)) throw new GrantExpired();
      if (res.status !== 200) throw failure();
      const data = page.parse(res.data);
      for (const item of data.items) if (term.test(item.name.trim())) matches.push(item.id);
      if (!data.nextCursor) {
        if (matches.length === 1) return matches[0];
        break;
      }
      params.set('cursor', data.nextCursor);
    }
    // Never broaden an ambiguous filter into a read of all categories.
    throw new ApiError(
      422,
      'PLUGIN_ARGUMENTS',
      'No unique matching category. Try asking for all Lapse expirations.',
    );
  }

  async execute(
    tx: Knex.Transaction,
    row: Connection,
    call: Call,
    zone: string,
    _now: Date,
    signal: AbortSignal,
    key: string,
  ) {
    if (row.mode !== 'live' || (tools[call.tool].write && !this.permits(row, tools[call.tool].scope)))
      throw failure();
    const binding = this.binding(row.id, row.user_id);
    let credentials = stored.parse(open(this.key, binding, row.credential_ciphertext!));
    if (credentials.until <= Date.now() + 5000) {
      if (!credentials.refresh) throw new GrantExpired();
      const next = await this.exchange(
        { grant_type: 'refresh_token', refresh_token: credentials.refresh },
        signal,
        credentials.scopes,
      ).catch(() => {
        throw new GrantExpired();
      }); // A lost response may already have rotated the refresh family.
      if (
        next.subject !== row.external_identity ||
        !next.credentials.refresh ||
        next.credentials.refresh === credentials.refresh
      )
        throw new GrantExpired();
      credentials = next.credentials;
      await tx('jarvis_plugin_connections')
        .where({ id: row.id, user_id: row.user_id, state: 'active' })
        .update({ credential_ciphertext: seal(this.key, binding, credentials), verified_at: new Date() });
    }
    const params = new URLSearchParams({ timezone: zone });
    const get = async (path: string) => {
      const response = await this.send(
        this.settings.origin,
        '/integrations/v1/items' + path + '?' + params,
        signal,
        credentials.access,
      );
      if ([401, 403].includes(response.status)) throw new GrantExpired();
      if (response.status !== 200) throw failure();
      return response.data;
    };
    if (tools[call.tool].write) {
      return mutate(call, key, (path, write) =>
        this.send(
          this.settings.origin,
          '/integrations/v1/items' + path,
          signal,
          credentials.access,
          undefined,
          undefined,
          write,
        ),
      );
    }
    if (call.tool === 'lapse.categories') {
      const categories = [];
      const query = new URLSearchParams({ kind: call.args.kind });
      for (let n = 0; n < 8; n++) {
        const response = await this.send(
          this.settings.origin,
          '/integrations/v1/categories?' + query,
          signal,
          credentials.access,
        );
        if ([401, 403].includes(response.status)) throw new GrantExpired();
        if (response.status !== 200) throw failure();
        const page = z
          .object({
            items: z.array(z.object({ id: z.number().int().positive(), name: label })).max(20),
            nextCursor: z.string().max(512).nullable(),
          })
          .parse(response.data);
        categories.push(...page.items);
        if (!page.nextCursor) return { items: [], categories, total: categories.length, hasMore: false };
        query.set('cursor', page.nextCursor);
      }
      return { items: [], categories, total: categories.length, hasMore: true };
    }
    if (call.tool === 'lapse.items.get') {
      const item = liveItem.parse(await get('/' + call.args.itemId));
      if (item.id !== call.args.itemId) throw failure();
      return { items: [item], total: 1, hasMore: false };
    }
    const list = call.tool === 'lapse.items.list' ? call.args : { offset: 0, limit: 20 };
    const range =
      call.tool === 'lapse.items.upcoming' || call.tool === 'lapse.items.summary' ? call.args : undefined;
    if (range) {
      params.set('from', range.from);
      params.set('to', range.to);
      const categoryId = range.category
        ? await this.categoryId(range.category, credentials.access, signal)
        : range.categoryId;
      if (categoryId) params.set('categoryId', String(categoryId));
    }
    // Omitting kind uses the grant version's default (both kinds for v2, expirations for v1).
    if (!(
      (range?.includeEvents && !range.category) ||
      (call.tool === 'lapse.items.list' && call.args.includeEvents)
    ))
      params.set('kind', 'EXPIRATION');
    const page = z.object({ items: z.array(liveItem).max(20), nextCursor: z.string().min(1).max(512).nullable() });
    const items: z.output<typeof liveItem>[] = [];
    let more = false;
    for (let i = 0; i < 8; i++) {
      const result = page.parse(await get(''));
      for (const entry of result.items) {
        if (entry.event && !range?.includeEvents && !(call.tool === 'lapse.items.list' && call.args.includeEvents))
          throw failure();
        // The filtered list may include an overlapping or recurring occurrence without an exact date in the projection.
        if (
          entry.event &&
          range &&
          (!entry.effectiveExpiryDate ||
            entry.effectiveExpiryDate < range.from ||
            entry.effectiveExpiryDate > range.to)
        )
          entry.effectiveExpiryDate = null;
        items.push(entry);
      }
      more = !!result.nextCursor;
      if (!result.nextCursor || (!range && items.length >= list.offset + list.limit)) break;
      params.set('cursor', result.nextCursor);
    }
    if (range) items.sort((a, b) => (a.effectiveExpiryDate ?? '').localeCompare(b.effectiveExpiryDate ?? ''));
    const end = list.offset + list.limit;
    return {
      items: items.slice(list.offset, end),
      total: items.length,
      hasMore: more || items.length > end,
      ...(range && { from: range.from, to: range.to }),
    };
  }
}
