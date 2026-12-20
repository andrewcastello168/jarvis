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
      client_id: client,
      redirect_uri: redirect,
      scope: 'items:read',
      state,
      code_challenge: hash(verifier),
      code_challenge_method: 'S256',
    });
    return { authorizationUrl: origin + '/oauth/authorize?' + params };
  }

  private form(values: Record<string, string>) {
    return new URLSearchParams({ client_id: this.settings.client, client_secret: this.settings.secret, ...values });
  }

  private async exchange(values: Record<string, string>, signal: AbortSignal) {
    const { origin } = this.settings;
    const response = await this.send(origin, '/oauth/token', signal, undefined, this.form(values));
    if ([400, 401, 403].includes(response.status)) throw new GrantExpired();
    if (response.status !== 200) throw failure();
    const issued = grant.parse(response.data);
    const identity = await this.send(origin, '/integrations/v1/identity', signal, issued.access_token);
    if (identity.status !== 200) throw new GrantExpired();
    const { sub } = z
      .object({
        iss: z.literal(origin),
        aud: z.literal('urn:lapse:integrations:v1'),
        sub: z.string().min(1).max(256),
        scope: z.literal('items:read'),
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

  async callback(db: Knex, state: string, code?: string) {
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
      if (!owner || !pending || !code || +pending.expires_at <= Date.now()) return false;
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
    await this.send(
      this.settings.origin,
      '/oauth/revoke',
      AbortSignal.timeout(3000),
      undefined,
      this.form({ token: credentials.refresh ?? credentials.access }),
    );
  }

  async execute(tx: Knex.Transaction, row: Connection, call: Call, zone: string, _now: Date, signal: AbortSignal) {
    if (row.mode !== 'live' || tools[call.tool].write) throw failure();
    const binding = this.binding(row.id, row.user_id);
    let credentials = stored.parse(open(this.key, binding, row.credential_ciphertext!));
    if (credentials.until <= Date.now() + 5000) {
      if (!credentials.refresh) throw new GrantExpired();
      const next = await this.exchange({ grant_type: 'refresh_token', refresh_token: credentials.refresh }, signal);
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
    let path = '/integrations/v1/items';
    if (call.tool === 'lapse.items.get') path += '/' + call.args.itemId;
    else for (const [k, v] of Object.entries(call.args)) if (v !== undefined) params.set(k, String(v));
    const response = await this.send(this.settings.origin, path + '?' + params, signal, credentials.access);
    if ([401, 403].includes(response.status)) throw new GrantExpired();
    if (response.status !== 200) throw failure();
    return response.data;
  }
}
