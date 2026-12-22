import { createHash, randomBytes, randomUUID } from 'node:crypto';
import type { Knex } from 'knex';
import { z } from 'zod';
import type { Config } from '../config';
import { issuerRequest } from '../discovery/http';
import { ApiError } from '../http';
import { type Call, type Connection, type PluginAdapter, tools } from './contracts';
import { fingerprint, open, seal } from './crypto';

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
  scope: z.literal('items:read'),
  expires_in: z.number().int().min(1).max(600),
});
const stored = z.object({ access: token, refresh: token.optional(), until: z.number() });
const failure = () => new ApiError(409, 'PLUGIN_CONNECTION', 'Link Lapse again from Integrations.');
export class GrantExpired extends Error {}
type Settings = NonNullable<Config['plugins']['oauth']>;

export class LapseOAuth implements PluginAdapter {
  readonly mode = 'live';
  readonly slug = 'lapse';
  constructor(
    private readonly settings: Settings,
    private readonly key: Buffer,
    private readonly send = issuerRequest,
  ) {}

  private binding(id: string, user: string) {
    return [this.settings.origin, this.settings.client, this.settings.redirect, user, id].join('|');
  }

  async health() {
    const { origin } = this.settings;
    const response = await this.send(origin, '/.well-known/oauth-authorization-server', AbortSignal.timeout(4000));
    return (
      response.status === 200 &&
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
        .safeParse(response.data).success
    );
  }

  async start(tx: Knex.Transaction, user: string, plugin: string) {
    const state = nonce(),
      verifier = nonce();
    const state_hash = hash(state);
    const { origin, client, redirect } = this.settings;
    await tx('jarvis_plugin_oauth')
      .insert({
        user_id: user,
        plugin_id: plugin,
        state_hash,
        verifier: seal(this.key, this.binding(state_hash, user), verifier),
        expires_at: new Date(Date.now() + 300000),
      })
      .onConflict(['user_id', 'plugin_id'])
      .merge();
    const params = new URLSearchParams({
      response_type: 'code',
      resource: 'urn:lapse:integrations:v1',
      client_id: client,
      redirect_uri: redirect,
      scope: 'items:read',
      state,
      code_challenge: hash(verifier),
      code_challenge_method: 'S256',
    });
    return { authorizationUrl: origin + '/oauth/authorize?' + params };
  }

  private get basic() {
    return Buffer.from(this.settings.client + ':' + this.settings.secret).toString('base64');
  }

  private async exchange(values: Record<string, string>, signal: AbortSignal) {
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
      const [pending] = await outer('jarvis_plugin_oauth').where({ state_hash, user_id: user }).delete().returning('*');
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
          const verifier = z.string().parse(open(this.key, this.binding(state_hash, user), pending.verifier));
          const { subject, credentials } = await this.exchange(
            { grant_type: 'authorization_code', code, code_verifier: verifier, redirect_uri: this.settings.redirect },
            AbortSignal.timeout(6000),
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
          await tx('jarvis_plugin_permissions').insert({
            user_id: user,
            connection_id: id,
            scope: 'items:read',
            policy: 'lapse-read-v1',
            granted_at: now,
          });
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
    const credentials = stored.parse(open(this.key, this.binding(row.id, row.user_id), row.credential_ciphertext!));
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
    throw new ApiError(422, 'PLUGIN_ARGUMENTS', 'No unique matching category. Try asking for all Lapse expirations.');
  }

  async execute(tx: Knex.Transaction, row: Connection, call: Call, zone: string, _now: Date, signal: AbortSignal) {
    if (row.mode !== 'live' || tools[call.tool].write) throw failure();
    const binding = this.binding(row.id, row.user_id);
    let credentials = stored.parse(open(this.key, binding, row.credential_ciphertext!));
    if (credentials.until <= Date.now() + 5000) {
      if (!credentials.refresh) throw new GrantExpired();
      const next = await this.exchange(
        { grant_type: 'refresh_token', refresh_token: credentials.refresh },
        signal,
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
    // Explicitly select expiration fields. Discard notes, reminders and any event information.
    const label = z
      .string()
      .max(240)
      .transform((value) =>
        value
          .replace(/[\p{Cc}\p{Cf}<>]/gu, ' ')
          .trim()
          .slice(0, 100),
      );
    const expiration = z
      .object({
        itemKind: z.literal('EXPIRATION').optional(),
        id: z.uuid(),
        name: label,
        category: label.nullable(),
        version: z.string().regex(/^[a-f0-9]{64}$/),
        expiryType: z.enum(['ONCE', 'NEVER', 'RECURRING']),
        effectiveExpiryDate: z.iso.date().nullable(),
        renewalMode: z.enum(['MANUAL', 'AUTOMATIC']).nullable(),
        canRenew: z.boolean(),
      })
      .transform(({ itemKind: _kind, ...item }) => ({ ...item, category: item.category || 'Lapse' }));
    if (call.tool === 'lapse.items.get') {
      return { items: [expiration.parse(await get('/' + call.args.itemId))], total: 1, hasMore: false };
    }
    const list = call.tool === 'lapse.items.list' ? call.args : { offset: 0, limit: 20 };
    const range = call.tool === 'lapse.items.upcoming' || call.tool === 'lapse.items.summary' ? call.args : undefined;
    if (range) {
      params.set('from', range.from);
      params.set('to', range.to);
      const categoryId = range.category
        ? await this.categoryId(range.category, credentials.access, signal)
        : range.categoryId;
      if (categoryId) params.set('categoryId', String(categoryId));
    }
    params.set('kind', 'EXPIRATION');
    const page = z.object({ items: z.array(expiration).max(20), nextCursor: z.string().min(1).max(512).nullable() });
    const items: z.output<typeof expiration>[] = [];
    let more = false;
    for (let i = 0; i < 8; i++) {
      const result = page.parse(await get(''));
      items.push(...result.items);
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
