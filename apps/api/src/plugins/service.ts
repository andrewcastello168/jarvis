import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import type { Knex } from 'knex';
import { CONFIG, DB, type Config } from '../config';
import { abortable } from '../discovery/http';
import { ApiError, type AuthenticatedRequest } from '../http';
import { localTime } from '../proactive/time';
import { action, mockCategories, mockMaster, resultView, scopes, tools, type Call, type Connection,
  type Execution, type Origin, type Outcome, type PluginAdapter, type Result, type Scope } from './contracts';
import { fingerprint, open, seal } from './crypto';
import { MockLapse } from './lapse';
import { LapseFailure } from './lapse-live';
import { LapseLink } from './lapse-link';

export const PLUGIN_ADAPTER_OVERRIDE = Symbol('PLUGIN_ADAPTER_OVERRIDE');
const day = 86_400_000;
const policy = 'lapse-mock-v1';
const missing = () => new ApiError(404, 'NOT_FOUND', 'This plugin connection or action is unavailable.');
const unavailable = () => new ApiError(503, 'PLUGIN_UNAVAILABLE', 'Lapse is unavailable in this environment.');
const denied = () => new ApiError(403, 'PLUGIN_SCOPE', 'Grant the required permission in Plugins first.');
const isWrite = (scope: Scope) => scope.startsWith('items:') && scope !== 'items:read';
const binding = (row: Pick<Execution, 'id' | 'user_id' | 'connection_id' | 'tool'>, kind: 'args' | 'result') =>
  [kind, row.id, row.user_id, row.connection_id, row.tool].join(':');
type Plugin = { id: string; slug: string; name: string; description: string; version: string; status: string };
type Source = { origin: Origin; conversationId?: string; replyId?: string };
const mock = new MockLapse();

function verifyResult(call: Call, raw: unknown) {
  const value = resultView.parse(raw);
  if (value.total < value.items.length || new Set(value.items.map(item => item.id)).size !== value.items.length) throw new Error('Invalid result');
  const { tool, args } = call;
  if (tool === 'lapse.items.upcoming' || tool === 'lapse.items.summary') {
    if (value.from !== args.from || value.to !== args.to || value.items.some(item =>
      !item.effectiveExpiryDate || item.effectiveExpiryDate < args.from || item.effectiveExpiryDate > args.to ||
      args.categoryId && mockCategories.find(category => category.id === args.categoryId)?.name !== item.category)) throw new Error('Invalid range result');
  } else if (tool !== 'lapse.items.list') {
    const item = value.items[0];
    if (value.total !== 1 || value.items.length !== 1 || value.hasMore) throw new Error('Invalid item result');
    if (tool === 'lapse.items.create') {
      const name = args.miId ? mockMaster.find(entry => entry.id === args.miId)?.name : args.itemName;
      if (!name || item.name !== name || item.expiryType !== args.expiryType ||
        args.expiryType === 'ONCE' && item.effectiveExpiryDate !== args.expiryDate) throw new Error('Unverified creation');
    } else if (item.id !== args.itemId || tool === 'lapse.items.renew' && item.effectiveExpiryDate !== args.new_expiry_date ||
        tool === 'lapse.items.update' && (item.version === args.version || args.itemName && item.name !== args.itemName ||
          args.mcId && mockCategories.find(category => category.id === args.mcId)?.name !== item.category)) throw new Error('Unverified item result');
  }
  return value;
}


@Injectable()
export class PluginService {
  private readonly adapter: PluginAdapter;

  constructor(@Inject(DB) private readonly db: Knex, @Inject(CONFIG) private readonly config: Config,
    @Inject(PLUGIN_ADAPTER_OVERRIDE) adapter: PluginAdapter | null, private readonly link: LapseLink) {
    this.adapter = adapter ?? mock;
  }

  get live() { return !!this.config.plugins.live; }
  get enabled() { return this.live || this.mockEnabled; }
  private get mockEnabled() {
    return this.config.plugins.mode === 'mock' && !!this.config.plugins.key && this.adapter.mode === 'mock' && this.adapter.slug === 'lapse';
  }
  private get key() { return this.config.plugins.key!; }

  private async owner(tx: Knex.Transaction, user: string) {
    if (!await tx('jarvis_users').where({ id: user, status: 'active' }).forUpdate().first('id')) throw missing();
  }

  private approved(db: Knex, slug = 'lapse') {
    if (slug !== this.adapter.slug) throw missing();
    return db<Plugin>('jarvis_plugins').where({ slug, status: 'approved' }).first();
  }

  private async active(db: Knex, user: string, now: Date) {
    if (!this.enabled) return;
    const plugin = await this.approved(db);
    if (plugin) return db<Connection>('jarvis_plugin_connections').where({
      user_id: user, plugin_id: plugin.id, state: 'active', mode: this.live ? 'live' : 'mock',
    }).whereNull('relink_at').where('expires_at', '>', now).first();
  }

  private async granted(db: Knex, connection: Connection, scope: Scope) {
    if (isWrite(scope) && (connection.mode !== 'mock' || !this.config.plugins.mockWrites)) return false;
    const required = scope === 'briefing:read' ? ['briefing:read', 'items:read'] : [scope];
    const grants = await db('jarvis_plugin_permissions').where({ user_id: connection.user_id, connection_id: connection.id })
      .whereIn('scope', required).whereNull('revoked_at').pluck('scope');
    return grants.length === required.length;
  }

  async canRead(user: string, now = new Date()) {
    const connection = await this.active(this.db, user, now);
    return !!connection && await this.granted(this.db, connection, 'items:read');
  }

  private log(db: Knex, connection: { id: string; user_id: string }, tool: string, outcome: string, now: Date, scope?: Scope, requestId?: string) {
    return db('jarvis_plugin_audit').insert({
      user_id: connection.user_id, connection_id: connection.id, tool, scope: scope ?? null, request_id: requestId ?? null,
      outcome, created_at: now,
    });
  }

  private async clear(tx: Knex.Transaction, connection: Connection, now: Date) {
    await tx('jarvis_plugin_connections').where({ id: connection.id }).update({
      state: 'revoked', revoked_at: now, credential_ciphertext: null, vault_reference: null, updated_at: now,
      refresh_fence: null, refresh_until: null,
    });
    await tx('jarvis_plugin_permissions').where({ connection_id: connection.id }).whereNull('revoked_at').update({ revoked_at: now });
    const prior = tx('jarvis_plugin_executions').where({ connection_id: connection.id });
    await prior.clone().where({ state: 'pending' }).update({ state: 'cancelled', finished_at: now, updated_at: now });
    await prior.update({ sealed_arguments: null, sealed_result: null });
    await tx('jarvis_plugin_mock_items').where({ connection_id: connection.id }).delete();
  }

  async connect(user: string, slug: string, now = new Date()) {
    if (!this.mockEnabled) throw unavailable();
    return this.db.transaction(async tx => {
      await this.owner(tx, user);
      const plugin = await this.approved(tx, slug);
      if (!plugin) throw missing();
      const scope = { user_id: user, plugin_id: plugin.id };
      const prior = await tx<Connection>('jarvis_plugin_connections').where({ ...scope, state: 'active' }).first();
      if (prior?.mode === 'mock' && +prior.expires_at > +now) return { state: 'connected', mode: 'mock' };
      if (prior?.mode === 'live') throw new ApiError(409, 'PLUGIN_CONNECTION', 'Disconnect the live Lapse account first.');
      if (prior) await this.clear(tx, prior, now);
      const [row] = await tx<Connection>('jarvis_plugin_connections').insert({
        ...scope, external_identity: 'mock:' + randomUUID(), mode: 'mock', verified_at: now, expires_at: new Date(+now + 30 * day),
      }).returning('*');
      const profile = await tx('jarvis_profiles').where({ user_id: user }).first('timezone');
      await mock.seed(tx, row, localTime(now, profile?.timezone ?? 'UTC').day);
      await this.log(tx, row, 'connection', 'connected', now);
      return { state: 'connected', mode: 'mock' };
    });
  }

  async finishLink(identity: AuthenticatedRequest['identity'], handoff: string, now = new Date()) {
    if (!this.live) throw unavailable();
    return this.db.transaction(async tx => {
      await this.owner(tx, identity.userId);
      const plugin = await this.approved(tx);
      if (!plugin) throw missing();
      const credential = await this.link.consume(tx, identity, handoff, now);
      const scope = { user_id: identity.userId, plugin_id: plugin.id, state: 'active' as const };
      const prior = await tx<Connection>('jarvis_plugin_connections').where(scope).first();
      if (prior && !prior.relink_at && +prior.expires_at > +now) {
        throw new ApiError(409, 'PLUGIN_CONNECTION', 'Disconnect the current Lapse account before linking another one.');
      }
      if (prior) await this.clear(tx, prior, now);
      const row = { id: randomUUID(), ...scope };
      const inserted = await tx('jarvis_plugin_connections').insert({
        ...row, external_identity: this.link.subject(credential), mode: 'live', verified_at: now,
        expires_at: new Date(credential.absolute), credential_ciphertext: this.link.encoded(row, credential),
      }).onConflict().ignore().returning('id');
      if (!inserted.length) throw new ApiError(409, 'PLUGIN_CONNECTION', 'This Lapse account cannot be linked to this JARVIS account.');
      await tx('jarvis_plugin_permissions').insert({
        user_id: identity.userId, connection_id: row.id, scope: 'items:read', granted_at: now, policy: 'lapse-live-v1-read',
      });
      await this.log(tx, row, 'connection', 'connected', now);
      return { state: 'connected', mode: 'live' };
    });
  }

  async disconnect(user: string, slug: string, now = new Date()) {
    const row = await this.db.transaction(async tx => {
      await this.owner(tx, user);
      const plugin = await this.approved(tx, slug);
      if (!plugin) throw missing();
      await tx('jarvis_lapse_link_attempts').where({ user_id: user }).update({
        verifier: null, credential: null, handoff_digest: null, expires_at: now,
      });
      const active = await tx<Connection>('jarvis_plugin_connections').where({ user_id: user, plugin_id: plugin.id, state: 'active' }).forUpdate().first();
      if (!active) return;
      await this.clear(tx, active, now);
      await this.log(tx, active, 'connection', 'disconnected', now);
      return active;
    });
    if (row?.mode !== 'live') return;
    const credential = this.live && this.link.saved(row);
    const confirmed = !!credential && await this.link.upstream.revoke(credential);
    return { state: 'disconnected', remoteRevocation: confirmed ? 'confirmed' : 'unconfirmed' };
  }

  async changeScope(user: string, slug: string, scope: Scope, grant: boolean, now = new Date()) {
    return this.db.transaction(async tx => {
      await this.owner(tx, user);
      if (slug !== 'lapse') throw missing();
      const row = await this.active(tx, user, now);
      if (!row) throw unavailable();
      if (grant && (isWrite(scope) && (row.mode !== 'mock' || !this.config.plugins.mockWrites) || scope === 'briefing:read' && !await this.granted(tx, row, 'items:read'))) throw denied();
      const selector = { user_id: user, connection_id: row.id, scope };
      const permissions = tx('jarvis_plugin_permissions').where(selector);
      const prior = await permissions.clone().first('revoked_at');
      if (grant && (!prior || prior.revoked_at)) {
        await tx('jarvis_plugin_permissions').insert({ ...selector, granted_at: now, revoked_at: null, policy: row.mode === 'live' ? 'lapse-live-v1-read' : policy })
          .onConflict(['connection_id', 'scope']).merge();
        await this.log(tx, row, 'permission', 'granted', now, scope);
      }
      if (!grant && prior && !prior.revoked_at) {
        await permissions.update({ revoked_at: now });
        if (scope === 'items:read') await tx('jarvis_plugin_permissions').where({
          connection_id: row.id, scope: 'briefing:read',
        }).whereNull('revoked_at').update({ revoked_at: now });
        const affected = tx('jarvis_plugin_executions').where({ connection_id: row.id }).where(q => {
          q.where({ scope });
          if (scope === 'items:read') q.orWhere({ origin: 'briefing' });
        });
        await affected.clone().where({ state: 'pending' }).update({ state: 'cancelled', finished_at: now, updated_at: now });
        await affected.update({ sealed_arguments: null, sealed_result: null });
        await this.log(tx, row, 'permission', 'revoked', now, scope);
      }
      return { scope, granted: grant };
    });
  }

  async catalog(user: string) {
    const plugin = await this.approved(this.db);
    return plugin ? [await this.describe(user, plugin)] : [];
  }

  private async describe(user: string, plugin: Plugin, time = new Date()) {
    const row = await this.active(this.db, user, time);
    const existing = await this.db<Connection>('jarvis_plugin_connections')
      .where({ user_id: user, plugin_id: plugin.id, state: 'active' }).first();
    const pending = this.live && !existing && !!await this.db('jarvis_lapse_link_attempts')
      .where({ user_id: user }).where('expires_at', '>', time)
      .where(builder => builder.whereNotNull('verifier').orWhereNotNull('credential')).first('state_digest');
    return {
      slug: plugin.slug, name: plugin.name, description: plugin.description, version: plugin.version,
      mode: this.live ? 'live' : this.mockEnabled ? 'mock' : 'unavailable', connected: !!row, liveAvailable: this.live,
      connectionState: row ? 'connected' : existing?.mode === this.config.plugins.mode ? 'expired' : pending ? 'pending' : 'disconnected',
      needsDisconnect: !!existing && existing.mode !== this.config.plugins.mode, expiresAt: row?.expires_at ?? null,
    };
  }

  async detail(user: string, slug: string, now = new Date()) {
    const plugin = await this.approved(this.db, slug);
    if (!plugin) throw missing();
    const connection = await this.active(this.db, user, now);
    const connected = await this.describe(user, plugin, now);
    const permissions = await Promise.all(scopes.map(async scope => ({
      scope, granted: connection ? await this.granted(this.db, connection, scope) : false,
      available: this.enabled && (!isWrite(scope) || this.mockEnabled && this.config.plugins.mockWrites),
    })));
    const pending = connection ? await this.db<Execution>('jarvis_plugin_executions').where({ connection_id: connection.id, state: 'pending' })
      .where('confirm_until', '>', now).orderBy('created_at', 'desc').limit(8).select('id', 'tool', 'created_at') : [];
    return { ...connected, permissions, tools: Object.entries(tools).map(([tool, spec]) => ({
      tool, scope: spec.scope, label: spec.label, write: spec.write,
      available: permissions.some(permission => permission.scope === spec.scope && permission.available && permission.granted),
    })), categories: this.mockEnabled ? mockCategories : [], masterItems: this.mockEnabled ? mockMaster : [],
    pending: pending.map(row => ({ id: row.id, tool: row.tool, createdAt: row.created_at })) };
  }

  async history(user: string, slug: string, offset: number) {
    const plugin = await this.approved(this.db, slug);
    if (!plugin) throw missing();
    const rows = await this.db('jarvis_plugin_audit as a').join('jarvis_plugin_connections as c', 'a.connection_id', 'c.id')
      .leftJoin('jarvis_plugin_executions as e', join => {
        join.on('e.request_id', '=', 'a.request_id').on('e.user_id', '=', 'a.user_id').on('e.connection_id', '=', 'a.connection_id');
      })
      .where({ 'a.user_id': user, 'c.plugin_id': plugin.id }).orderBy('a.created_at', 'desc').orderBy('a.id')
      .offset(offset).limit(21).select('a.id', 'a.tool', 'a.outcome', 'a.scope',
        { at: 'a.created_at', mode: 'c.mode', requestId: 'a.request_id', actionId: 'e.id' });
    return { items: rows.slice(0, 20), hasMore: rows.length > 20 };
  }

  async pruneExpired(now = new Date(), user?: string, db = this.db) {
    const oldLinks = db('jarvis_lapse_link_attempts').where('created_at', '<=', new Date(+now - 300_000))
      .orderBy('created_at').select('state_digest').limit(40);
    if (user) oldLinks.where({ user_id: user });
    await db('jarvis_lapse_link_attempts').whereIn('state_digest', oldLinks).delete();
    for (const [table, column, cutoff] of [
      ['jarvis_plugin_executions', 'expires_at', now], ['jarvis_plugin_audit', 'created_at', new Date(+now - 90 * day)],
    ] as const) {
      const old = db(table).where(column, '<=', cutoff).orderBy(column).limit(40).select('id');
      if (user) old.where({ user_id: user });
      await db(table).whereIn('id', old).delete();
    }
  }

  private async reserve(user: string, requestId: string, call: Call, source: Source, now: Date) {
    if (!this.enabled) throw unavailable();
    return this.db.transaction(async tx => {
      await this.owner(tx, user);
      await this.pruneExpired(now, user, tx);
      const connection = await this.active(tx, user, now);
      if (!connection) throw new ApiError(409, 'PLUGIN_CONNECTION', 'Connect or reauthorize Lapse in Plugins first.');
      const spec = tools[call.tool];
      const scope = source.origin === 'briefing' ? 'briefing:read' : spec.scope;
      const hash = fingerprint(this.key, [call, source, connection.id]);
      const found = await tx<Execution>('jarvis_plugin_executions').where({ user_id: user, request_id: requestId }).first();
      if (found) {
        if (found.fingerprint !== hash) throw new ApiError(409, 'PLUGIN_DUPLICATE', 'This request ID is already in use.');
        return { row: found };
      }
      const recent = await tx('jarvis_plugin_executions').where({ user_id: user }).where('created_at', '>=', new Date(+now - 60_000)).count('* as total').first();
      if (Number(recent?.total) >= this.config.plugins.attempts) throw new ApiError(429, 'PLUGIN_RATE', 'Try again in a minute.');
      if (spec.write && (source.origin === 'briefing' || connection.mode === 'live')) throw denied();
      const allowed = await this.granted(tx, connection, scope);
      const row = { id: randomUUID(), user_id: user, connection_id: connection.id, tool: call.tool };
      const state = !allowed ? 'denied' : spec.write ? 'pending' : 'running';
      const token = state === 'running' ? randomUUID() : null;
      const [saved] = await tx<Execution>('jarvis_plugin_executions').insert({
        ...row, request_id: requestId, conversation_id: source.conversationId ?? null, reply_id: source.replyId ?? null,
        state, scope, origin: source.origin, mutation: spec.write, fingerprint: hash,
        sealed_arguments: allowed ? seal(this.key, binding(row, 'args'), call.args) : null,
        confirm_until: state === 'pending' ? new Date(+now + 5 * 60_000) : null, expires_at: new Date(+now + 30 * day),
        lease_token: token, lease_until: token ? new Date(+now + 15_000) : null, created_at: now, updated_at: now,
      }).returning('*');
      await this.log(tx, connection, call.tool, state, now, scope, requestId);
      return { row: saved, token };
    });
  }

  async run(user: string, requestId: string, call: Call, source: Source, signal: AbortSignal, now = new Date()) {
    signal.throwIfAborted();
    const { row, token } = await this.reserve(user, requestId, action(call.tool, call.args), source, now);
    if (token) await this.dispatch(user, row.id, token, signal, now);
    return this.status(user, row.id, now);
  }

  private async settle(tx: Knex.Transaction, row: Execution, state: Outcome, now: Date, code?: string, result?: Result) {
    await tx<Execution>('jarvis_plugin_executions').where({ id: row.id, user_id: row.user_id }).update({
      state, code: code ?? null, sealed_arguments: null, sealed_result: result ? seal(this.key, binding(row, 'result'), result) : null,
      lease_token: null, lease_until: null, finished_at: now, updated_at: now,
    });
    await this.log(tx, { id: row.connection_id, user_id: row.user_id }, row.tool, state, now, row.scope, row.request_id);
  }

  private async dispatch(user: string, id: string, token: string, parent: AbortSignal, now: Date) {
    if (this.live) return this.dispatchLive(user, id, token, parent, now);
    await this.db.transaction(async tx => {
      await this.owner(tx, user);
      const row = await tx<Execution>('jarvis_plugin_executions').where({ id, user_id: user, state: 'running', lease_token: token })
        .where('lease_until', '>', now).forUpdate().first();
      if (!row) return;
      const connection = await this.active(tx, user, now);
      if (!connection || connection.id !== row.connection_id || !await this.granted(tx, connection, row.scope)) {
        await this.settle(tx, row, 'denied', now, 'PLUGIN_SCOPE');
        return;
      }
      if (row.origin === 'briefing') {
        const pref = await tx('jarvis_preferences').where({ user_id: user }).forShare().first('privacy', 'notifications');
        if (pref?.privacy?.personalization === false || pref?.notifications?.briefing !== true) {
          await this.settle(tx, row, 'denied', now, 'PLUGIN_SCOPE');
          return;
        }
      }
      let call: Call;
      try {
        call = action(row.tool, open(this.key, binding(row, 'args'), row.sealed_arguments!));
        const source: Source = { origin: row.origin, ...(row.conversation_id ? { conversationId: row.conversation_id, replyId: row.reply_id! } : {}) };
        if (fingerprint(this.key, [call, source, connection.id]) !== row.fingerprint || tools[call.tool].write !== row.mutation) throw new Error();
      } catch {
        await this.settle(tx, row, 'failed', now, 'PLUGIN_PAYLOAD');
        return;
      }
      if (parent.aborted) { await this.settle(tx, row, 'cancelled', now); return; }
      const profile = await tx('jarvis_profiles').where({ user_id: user }).first('timezone');
      const signal = AbortSignal.any([parent, AbortSignal.timeout(3000)]);
      try {
        const result = await tx.transaction(async save => {
          const raw = await abortable(this.adapter.execute(save, connection, call, profile?.timezone ?? 'UTC', now, signal), signal);
          signal.throwIfAborted();
          return verifyResult(call, raw);
        });
        if (row.origin === 'briefing') result.items = result.items.slice(0, 3);
        await this.settle(tx, row, 'succeeded', now, undefined, result);
      } catch (error) {
        const known = error instanceof ApiError && ['PLUGIN_ITEM','PLUGIN_CAPACITY','PLUGIN_CONFLICT'].includes(String((error.getResponse() as { code?: string }).code));
        const state = row.mutation && !known ? 'ambiguous' : parent.aborted ? 'cancelled' : 'failed';
        await this.settle(tx, row, state, now, known ? String((error.getResponse() as { code?: string }).code) : signal.aborted ? 'PLUGIN_TIMEOUT' : 'PLUGIN_RESPONSE');
      }
    });
  }

  private async livePermission(tx: Knex.Transaction, row: Execution, now: Date) {
    const connection = await this.active(tx, row.user_id, now);
    if (!connection || connection.mode !== 'live' || connection.id !== row.connection_id || row.mutation ||
      !await this.granted(tx, connection, row.scope)) return;
    if (row.origin === 'briefing') {
      const pref = await tx('jarvis_preferences').where({ user_id: row.user_id }).forShare().first('privacy', 'notifications');
      if (pref?.privacy?.personalization === false || pref?.notifications?.briefing !== true) return;
    }
    return connection;
  }

  private async dispatchLive(user: string, id: string, token: string, parent: AbortSignal, now: Date) {
    const ownedExecution = { id, user_id: user, state: 'running' as const, lease_token: token };
    const admission = await this.db.transaction(async tx => {
      await this.owner(tx, user);
      const row = await tx<Execution>('jarvis_plugin_executions').where(ownedExecution).where('lease_until', '>', now).forUpdate().first();
      if (!row) return;
      const connection = await this.livePermission(tx, row, now);
      if (!connection) { await this.settle(tx, row, 'denied', now, 'PLUGIN_SCOPE'); return; }
      try {
        const call = action(row.tool, open(this.key, binding(row, 'args'), row.sealed_arguments!));
        const source: Source = { origin: row.origin, ...(row.conversation_id ? { conversationId: row.conversation_id, replyId: row.reply_id! } : {}) };
        if (fingerprint(this.key, [call, source, connection.id]) !== row.fingerprint || tools[call.tool].write) throw new Error();
        const profile = await tx('jarvis_profiles').where({ user_id: user }).first('timezone');
        return { row, connection, call, timezone: profile?.timezone ?? 'UTC' };
      } catch {
        await this.settle(tx, row, 'failed', now, 'PLUGIN_PAYLOAD');
      }
    });
    if (!admission) return;
    const { row, connection, call, timezone } = admission;
    const signal = AbortSignal.any([parent, AbortSignal.timeout(9000)]);
    let result: Result | undefined;
    let code: string | undefined;
    try {
      signal.throwIfAborted();
      const credential = await this.link.token(connection, signal);
      signal.throwIfAborted();
      const permitted = await this.db.transaction(async tx => {
        await this.owner(tx, user);
        return this.livePermission(tx, row, new Date());
      });
      if (!permitted) throw new LapseFailure('PLUGIN_SCOPE');
      result = await this.link.upstream.read(credential, call, timezone, signal);
      signal.throwIfAborted();
      if (row.origin === 'briefing') result.items = result.items.slice(0, 3);
    } catch (error) {
      result = undefined;
      code = error instanceof LapseFailure ? error.code : signal.aborted ? 'PLUGIN_TIMEOUT' : 'PLUGIN_RESPONSE';
      if (code === 'PLUGIN_RELINK' && !parent.aborted) await this.link.invalidate(user, connection.id);
    }
    await this.db.transaction(async tx => {
      await this.owner(tx, user);
      const settledAt = new Date();
      const current = await tx<Execution>('jarvis_plugin_executions').where(ownedExecution).where('lease_until', '>', settledAt).forUpdate().first();
      if (!current) return;
      if (result && !parent.aborted && await this.livePermission(tx, current, settledAt)) {
        await tx('jarvis_plugin_connections').where({ id: connection.id, state: 'active' }).whereNull('relink_at')
          .update({ verified_at: settledAt, updated_at: settledAt });
        await this.settle(tx, current, 'succeeded', settledAt, undefined, result);
      } else {
        await this.settle(tx, current, parent.aborted ? 'cancelled' : code === 'PLUGIN_SCOPE' || result ? 'denied' : 'failed',
          settledAt, code ?? 'PLUGIN_SCOPE');
      }
    });
  }

  async decide(user: string, id: string, decision: 'confirm' | 'cancel', signal: AbortSignal, now = new Date()) {
    const token = await this.db.transaction(async tx => {
      await this.owner(tx, user);
      const row = await tx<Execution>('jarvis_plugin_executions').where({ user_id: user, id }).where('expires_at', '>', now).forUpdate().first();
      if (!row) throw missing();
      if (!row.mutation || row.state !== 'pending') return;
      if (!row.confirm_until || +row.confirm_until <= +now) { await this.settle(tx, row, 'expired', now); return; }
      if (decision === 'cancel') { await this.settle(tx, row, 'cancelled', now); return; }
      const connection = await this.active(tx, user, now);
      if (!connection || connection.id !== row.connection_id || !await this.granted(tx, connection, row.scope)) {
        await this.settle(tx, row, 'denied', now, 'PLUGIN_SCOPE');
        return;
      }
      const token = randomUUID();
      await tx('jarvis_plugin_executions').where({ id }).update({
        state: 'running', lease_token: token, lease_until: new Date(+now + 15_000), updated_at: now,
      });
      await this.log(tx, connection, row.tool, 'confirmed', now, row.scope, row.request_id);
      return token;
    });
    if (token) await this.dispatch(user, id, token, signal, now);
    return this.status(user, id, now);
  }

  private async view(db: Knex, row: Execution, now: Date, connection?: Connection) {
    const expired = row.state === 'pending' && row.confirm_until && +row.confirm_until <= +now;
    const abandoned = row.state === 'running' && row.lease_until && +row.lease_until <= +now;
    const state = expired ? 'expired' : abandoned ? row.mutation ? 'ambiguous' : 'failed' : row.state;
    let permitted = !!connection && connection.id === row.connection_id && await this.granted(db, connection, row.scope);
    const mode = connection?.id === row.connection_id ? connection.mode :
      (await db<Connection>('jarvis_plugin_connections').where({ id: row.connection_id, user_id: row.user_id }).first('mode'))?.mode ?? 'mock';
    if (permitted && connection?.mode === 'live' && +connection.verified_at <= +now - 60 * 60_000) permitted = false;
    if (permitted && row.origin === 'briefing') {
      const preference = await db('jarvis_preferences').where({ user_id: row.user_id }).first('privacy', 'notifications');
      permitted = preference?.privacy?.personalization !== false && preference?.notifications?.briefing === true;
    }
    let result: Result | undefined;
    let change: unknown;
    if (permitted && this.enabled && +row.expires_at > +now) {
      try {
        if (state === 'succeeded' && row.sealed_result) result = resultView.parse(open(this.key, binding(row, 'result'), row.sealed_result));
        if (state === 'pending' && row.sealed_arguments) change = action(row.tool, open(this.key, binding(row, 'args'), row.sealed_arguments)).args;
      } catch { /* Damaged or inaccessible sealed fields remain private. */ }
    }
    return { id: row.id, plugin: 'Lapse', mode, tool: row.tool, label: tools[row.tool]?.label ?? 'Lapse action',
      scope: row.scope, state, mutation: row.mutation, result, change, canConfirm: !!change && state === 'pending', confirmUntil: row.confirm_until,
      code: row.code, createdAt: row.created_at, dataAvailable: !!result };
  }

  async status(user: string, id: string, now = new Date()) {
    return this.db.transaction(async tx => {
      await this.owner(tx, user);
      const row = await tx<Execution>('jarvis_plugin_executions').where({ id, user_id: user }).where('expires_at', '>', now).forUpdate().first();
      if (!row) throw missing();
      if (row.state === 'pending' && row.confirm_until && +row.confirm_until <= +now) {
        await this.settle(tx, row, 'expired', now);
        row.state = 'expired';
      } else if (row.state === 'running' && row.lease_until && +row.lease_until <= +now) {
        row.state = row.mutation ? 'ambiguous' : 'failed';
        await this.settle(tx, row, row.state, now, 'PLUGIN_TIMEOUT');
      }
      return this.view(tx, row, now, await this.active(tx, user, now));
    });
  }

  async conversationViews(user: string, id: string, replies: string[], now = new Date()) {
    if (!replies.length) return new Map<string, Awaited<ReturnType<PluginService['view']>>>();
    const rows = await this.db<Execution>('jarvis_plugin_executions').where({ user_id: user, conversation_id: id, origin: 'assistant' })
      .whereIn('reply_id', replies).where('expires_at', '>', now);
    if (!rows.length) return new Map<string, Awaited<ReturnType<PluginService['view']>>>();
    const connection = await this.active(this.db, user, now);
    return new Map(await Promise.all(rows.map(async row => [row.reply_id!, await this.view(this.db, row, now, connection)] as const)));
  }

  async briefing(user: string, requestId: string, from: string, to: string, signal: AbortSignal, now: Date) {
    const connection = await this.active(this.db, user, now);
    if (!connection || !await this.granted(this.db, connection, 'briefing:read')) return;
    try {
      const report = await this.run(user, requestId, { tool: 'lapse.items.upcoming', args: { from, to, ...(connection.mode === 'live' ? { kind: 'ALL' as const } : {}) } }, { origin: 'briefing' }, signal, now);
      if (report.result?.items.length) return report.id;
    } catch { /* Briefing generation is independent from plugin availability. */ }
  }

  async briefingView(user: string, id: string) {
    const row = await this.db<Execution>('jarvis_plugin_executions').where({ id, user_id: user, origin: 'briefing' })
      .where('expires_at', '>', new Date()).first();
    if (!row) return null;
    const view = await this.view(this.db, row, new Date(), await this.active(this.db, user, new Date()));
    return view.result?.items.length ? { ...view, result: { ...view.result, items: view.result.items.slice(0, 3) } } : null;
  }
}
export type PluginActivity = Awaited<ReturnType<PluginService['status']>>;
