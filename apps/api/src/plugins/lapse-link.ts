import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { Controller, Get, Inject, Injectable, Query, Res } from '@nestjs/common';
import type { Response } from 'express';
import type { Knex } from 'knex';
import { z } from 'zod';
import { CONFIG, DB, type Config } from '../config';
import { ApiError, type AuthenticatedRequest } from '../http';
import type { Connection } from './contracts';
import { open, seal } from './crypto';
import { credentialSchema, LapseFailure, LiveLapse, type Credential } from './lapse-live';

type Identity = AuthenticatedRequest['identity'];
type Attempt = {
  state_digest: string; user_id: string; family_id: string; surface: 'web' | 'native';
  verifier: string | null; credential: string | null; handoff_digest: string | null;
  created_at: Date; expires_at: Date;
};
const hash = (value: string) => createHash('sha256').update(value).digest();
const nonce = () => randomBytes(32).toString('base64url');
const opaque = z.string().regex(/^[A-Za-z0-9_-]{43}$/);
const stateError = () => new ApiError(400, 'PLUGIN_LINK', 'This Lapse authorization is invalid or expired. Start again in Plugins.');

@Injectable()
export class LapseLink {
  constructor(@Inject(DB) private readonly db: Knex, @Inject(CONFIG) private readonly config: Config, readonly upstream: LiveLapse) {}

  private get key() { return this.config.plugins.key!; }

  private attemptBinding(row: Attempt, usage: string) {
    const { issuer, clientId, callback } = this.upstream.settings;
    return JSON.stringify([usage, row.state_digest, row.user_id, row.family_id, row.surface, issuer, clientId, callback]);
  }

  private credentialBinding(row: Pick<Connection, 'id' | 'user_id'>) {
    const { issuer, clientId } = this.upstream.settings;
    return JSON.stringify(['lapse-credential', row.user_id, row.id, issuer, clientId]);
  }

  encoded(row: Pick<Connection, 'id' | 'user_id'>, credential: Credential) {
    return seal(this.key, this.credentialBinding(row), credential);
  }

  saved(row: Connection) {
    try { return credentialSchema.parse(open(this.key, this.credentialBinding(row), row.credential_ciphertext!)); }
    catch { return null; }
  }

  subject(credential: Credential) {
    return 'lapse:' + hash(JSON.stringify([this.upstream.settings.issuer, credential.sub])).toString('hex');
  }

  async start(identity: Identity, surface: Attempt['surface'], now = new Date()) {
    if (surface === 'web' && !this.upstream.settings.webReturn) {
      throw new ApiError(503, 'PLUGIN_UNAVAILABLE', 'The web return URL for Lapse is unavailable.');
    }
    const state = nonce();
    const verifier = nonce();
    const authorizationUrl = this.upstream.authorize(state, hash(verifier).toString('base64url'));
    const row: Attempt = { state_digest: hash(state).toString('hex'), user_id: identity.userId, family_id: identity.familyId, surface,
      verifier: null, credential: null, handoff_digest: null, created_at: now, expires_at: new Date(+now + 300_000) };
    await this.db.transaction(async tx => {
      if (!await tx('jarvis_users').where({ id: identity.userId, status: 'active' }).forUpdate().first('id')) throw stateError();
      const recent = await tx('jarvis_lapse_link_attempts').where({ user_id: identity.userId })
        .where('created_at', '>', new Date(+now - 300_000)).count('* as count').first();
      if (Number(recent?.count) >= 5) throw new ApiError(429, 'PLUGIN_RATE', 'Wait before requesting another Lapse authorization.');
      const expired = tx('jarvis_lapse_link_attempts').where('created_at', '<=', new Date(+now - 300_000)).orderBy('created_at').select('state_digest').limit(40);
      await tx('jarvis_lapse_link_attempts').whereIn('state_digest', expired).delete();
      await tx('jarvis_lapse_link_attempts').where({ user_id: identity.userId, family_id: identity.familyId })
        .update({ verifier: null, credential: null, handoff_digest: null, expires_at: now });
      await tx('jarvis_lapse_link_attempts').insert({ ...row, verifier: seal(this.key, this.attemptBinding(row, 'pkce'), verifier) });
    });
    return { authorizationUrl, expiresAt: row.expires_at };
  }

  async callback(raw: unknown, now = new Date()) {
    const query = z.strictObject({ state: opaque, iss: z.string().max(2048), code: opaque.optional(),
      error: z.string().max(80).optional(), error_description: z.string().max(500).optional() }).safeParse(raw);
    if (!query.success || (!!query.data.code === !!query.data.error)) throw stateError();
    const input = query.data;
    const row = await this.db.transaction(async tx => {
      const where = { state_digest: hash(input.state).toString('hex') };
      const attempt = await tx<Attempt>('jarvis_lapse_link_attempts').where(where)
        .whereNotNull('verifier').where('expires_at', '>', now).forUpdate().first();
      if (!attempt) return;
      await tx('jarvis_lapse_link_attempts').where(where).update({ verifier: null });
      const session = await tx('jarvis_sessions as session').join('jarvis_users as owner', 'owner.id', 'session.user_id')
        .where({ 'session.user_id': attempt.user_id, 'session.family_id': attempt.family_id, 'owner.status': 'active' })
        .whereNull('session.revoked_at').whereNull('session.rotated_at').where('session.expires_at', '>', now).first('session.id');
      if (session) return attempt;
    });
    if (!row || input.iss !== this.upstream.settings.issuer) throw stateError();
    const returnUrl = new URL(row.surface === 'web' ? this.upstream.settings.webReturn : 'jarvis:///integration/lapse');
    if (!input.code) { returnUrl.searchParams.set('status', 'denied'); return { url: returnUrl, surface: row.surface }; }
    let credential: Credential;
    try {
      const verifier = opaque.parse(open(this.key, this.attemptBinding(row, 'pkce'), row.verifier!));
      credential = await this.upstream.exchange({ code: input.code, verifier }, AbortSignal.timeout(6500));
    } catch {
      returnUrl.searchParams.set('status', 'failed');
      return { url: returnUrl, surface: row.surface };
    }
    const handoff = nonce();
    const stored = await this.db('jarvis_lapse_link_attempts').where({ state_digest: row.state_digest })
      .where('expires_at', '>', new Date()).whereNull('handoff_digest')
      .update({ credential: seal(this.key, this.attemptBinding(row, 'handoff'), credential), handoff_digest: hash(handoff).toString('hex') });
    if (!stored) {
      await this.upstream.revoke(credential);
      throw stateError();
    }
    returnUrl.searchParams.set('link', handoff);
    return { url: returnUrl, surface: row.surface };
  }

  async consume(tx: Knex.Transaction, identity: Identity, handoff: string, now: Date) {
    const where = { handoff_digest: hash(handoff).toString('hex'), user_id: identity.userId, family_id: identity.familyId };
    const row = await tx<Attempt>('jarvis_lapse_link_attempts').where(where).where('expires_at', '>', now).forUpdate().first();
    if (!row?.credential) throw stateError();
    const credential = credentialSchema.parse(open(this.key, this.attemptBinding(row, 'handoff'), row.credential));
    if (credential.absolute <= +now) throw stateError();
    await tx('jarvis_lapse_link_attempts').where(where).update({ credential: null, handoff_digest: null });
    return credential;
  }

  async invalidate(user: string, connectionId: string, now = new Date(), fence?: string) {
    const query = this.db('jarvis_plugin_connections').where({ id: connectionId, user_id: user, state: 'active', mode: 'live' });
    if (fence) query.where({ refresh_fence: fence });
    await query.update({ credential_ciphertext: null, refresh_fence: null, refresh_until: null, relink_at: now, updated_at: now });
  }

  async token(connection: Connection, signal: AbortSignal) {
    const admission = await this.db.transaction(async tx => {
      const row = await tx<Connection>('jarvis_plugin_connections')
        .where({ id: connection.id, user_id: connection.user_id, state: 'active', mode: 'live' }).forUpdate().first();
      const now = new Date();
      if (!row || row.relink_at || +row.expires_at <= +now) return null;
      const credential = this.saved(row);
      if (!credential || row.refresh_fence && row.refresh_until && +row.refresh_until <= +now) {
        await tx('jarvis_plugin_connections').where({ id: row.id })
          .update({ credential_ciphertext: null, relink_at: now, refresh_fence: null, refresh_until: null, updated_at: now });
        return null;
      }
      if (credential.expires > +now + 30_000) return { credential };
      if (row.refresh_fence) throw new LapseFailure('PLUGIN_BUSY');
      const fence = randomUUID();
      await tx('jarvis_plugin_connections').where({ id: row.id })
        .update({ refresh_fence: fence, refresh_until: new Date(+now + 15_000), updated_at: now });
      return { credential, fence };
    });
    if (!admission) throw new LapseFailure('PLUGIN_RELINK');
    if (!admission.fence) return admission.credential;
    let credential: Credential;
    try {
      credential = await this.upstream.exchange({ previous: admission.credential }, signal);
    } catch {
      // The provider may have consumed the previous credential. Never issue it again.
      await this.invalidate(connection.user_id, connection.id, new Date(), admission.fence);
      throw new LapseFailure('PLUGIN_RELINK');
    }
    const now = new Date();
    const updated = await this.db('jarvis_plugin_connections')
      .where({ id: connection.id, user_id: connection.user_id, state: 'active', refresh_fence: admission.fence })
      .where('refresh_until', '>', now)
      .update({ credential_ciphertext: this.encoded(connection, credential), refresh_fence: null, refresh_until: null, updated_at: now });
    if (!updated) {
      await this.upstream.revoke(credential);
      throw new LapseFailure('PLUGIN_RELINK');
    }
    return credential;
  }
}

@Controller('oauth/lapse')
export class LapseCallbackController {
  constructor(private readonly lapse: LapseLink) {}

  @Get('callback')
  async callback(@Query() query: unknown, @Res() response: Response) {
    response.set({ 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer',
      'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'; base-uri 'none'" });
    const { url, surface } = await this.lapse.callback(query);
    if (surface === 'web') { response.redirect(303, url.href); return; }
    // All URL components come from a fixed route or a base64url nonce, never provider messages.
    response.type('html').send('<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Return to JARVIS</title><main><h1>Lapse authorization</h1><a href="' + url.href + '">Return to JARVIS</a></main></html>');
  }
}
