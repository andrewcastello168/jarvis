import { Inject, Injectable } from '@nestjs/common';
import { createLocalJWKSet, jwtVerify, type JSONWebKeySet } from 'jose';
import { z } from 'zod';
import { CONFIG, type Config } from '../config';
import { restrictedHttps } from '../discovery/http';
import { ApiError } from '../http';
import { resultView, type Call, type Result } from './contracts';

export const LAPSE_HTTP = Symbol('LAPSE_HTTP');
export const audience = 'urn:lapse:integrations:v1';
const scope = 'items:read';
const tokenText = z.string().regex(/^[A-Za-z0-9_-]{43}$/);
const claims = z.object({ sub: z.uuid(), grant_id: z.uuid(), family_id: z.uuid(),
  jti: z.uuid(), iat: z.number().int(), exp: z.number().int(), aud: z.literal(audience), scope: z.literal(scope) });
const tokenResponse = z.object({
  access_token: z.string().min(1).max(4096), refresh_token: tokenText,
  token_type: z.literal('Bearer'), expires_in: z.literal(600), scope: z.literal(scope),
});
export const credentialSchema = z.strictObject({
  access: z.string().min(1).max(4096), refresh: tokenText, sub: z.uuid(), grant: z.uuid(), family: z.uuid(),
  expires: z.number().int(), absolute: z.number().int(),
});
export type Credential = z.output<typeof credentialSchema>;

const day = z.iso.date();
const instant = z.iso.datetime({ offset: true });
const rawItem = z.object({
  id: z.uuid(), name: z.string().min(1).max(240), categoryId: z.number().int().min(1).max(2147483647),
  category: z.string().min(1).max(240).nullable(), version: z.string().regex(/^[a-f0-9]{64}$/),
});
const expiration = rawItem.extend({
  itemKind: z.literal('EXPIRATION').optional(), effectiveExpiryDate: day.nullable(),
  expiryType: z.enum(['ONCE', 'NEVER', 'RECURRING']), renewalMode: z.enum(['MANUAL', 'AUTOMATIC']).nullable(), canRenew: z.boolean(),
});
const occurrence = z.object({ startDate: day, endDate: day, startsAt: instant });
const event = rawItem.extend({
  itemKind: z.literal('EVENT'), event: z.object({ allDay: z.boolean(), timezone: z.string().max(100) }),
  eventStatus: z.enum(['UPCOMING', 'ONGOING', 'ENDED']), currentOccurrences: z.array(occurrence).max(100),
  nextOccurrence: occurrence.nullable(), anchorOccurrence: occurrence.nullable(),
});
const providerItem = z.union([event, expiration]);
const page = z.object({ items: z.array(providerItem).max(20), nextCursor: z.string().min(1).max(300).nullable() });

function publicText(value: string) {
  return value.replace(/[\p{Cc}\p{Cf}]/gu, ' ').trim() || 'Untitled';
}

export class LapseFailure extends Error {
  constructor(readonly code: string) { super(code); }
}

@Injectable()
export class LiveLapse {
  constructor(@Inject(CONFIG) private readonly config: Config, @Inject(LAPSE_HTTP) private readonly http: typeof restrictedHttps) {}

  get settings() {
    const value = this.config.plugins.live;
    if (!value) throw new ApiError(503, 'PLUGIN_UNAVAILABLE', 'Live Lapse is unavailable.');
    return value;
  }

  authorize(state: string, challenge: string) {
    const { issuer, clientId, callback } = this.settings;
    const url = new URL('/oauth/authorize', issuer);
    url.search = new URLSearchParams({ response_type: 'code', client_id: clientId, redirect_uri: callback,
      scope, state, code_challenge: challenge, code_challenge_method: 'S256', resource: audience }).toString();
    return url.href;
  }

  private async request(path: string, signal: AbortSignal, auth?: string, form?: Record<string, string>) {
    const headers: Record<string, string> = { Accept: 'application/json' };
    if (auth) headers.Authorization = auth;
    const body = form && new URLSearchParams(form).toString();
    if (body !== undefined) {
      headers['Content-Type'] = 'application/x-www-form-urlencoded';
      headers['Content-Length'] = String(Buffer.byteLength(body));
    }
    return this.http(new URL(path, this.settings.issuer), headers, signal, body);
  }

  private json(response: Awaited<ReturnType<typeof restrictedHttps>>) {
    if (response.status === 401 || response.status === 403) throw new LapseFailure('PLUGIN_RELINK');
    if (response.status !== 200 || !response.body) throw new LapseFailure('PLUGIN_UNAVAILABLE');
    try { return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(response.body)) as unknown; }
    catch { throw new LapseFailure('PLUGIN_RESPONSE'); }
  }

  private basic() {
    const { clientId, secret } = this.settings;
    return 'Basic ' + Buffer.from(clientId + ':' + secret).toString('base64');
  }

  async exchange(form: { code: string; verifier: string } | { previous: Credential }, signal: AbortSignal) {
    const { issuer, callback, clientId } = this.settings;
    const previous = 'previous' in form ? form.previous : undefined;
    const input: Record<string, string> = 'code' in form ? { grant_type: 'authorization_code', code: form.code, code_verifier: form.verifier, redirect_uri: callback } :
      { grant_type: 'refresh_token', refresh_token: form.previous.refresh };
    // Check the pinned contract before dispatching a single-use credential.
    const meta = z.object({ issuer: z.literal(issuer), jwks_uri: z.literal(issuer + '/.well-known/jwks.json'),
      authorization_endpoint: z.literal(issuer + '/oauth/authorize'), token_endpoint: z.literal(issuer + '/oauth/token'),
      revocation_endpoint: z.literal(issuer + '/oauth/revoke'), authorization_response_iss_parameter_supported: z.literal(true) });
    meta.parse(this.json(await this.request('/.well-known/oauth-authorization-server', signal)));
    const token = tokenResponse.parse(this.json(await this.request('/oauth/token', signal, this.basic(), input)));
    const rawKeys = z.object({ keys: z.array(z.object({ kty: z.literal('RSA'), kid: z.string().min(1).max(256),
      n: z.string(), e: z.string() }).passthrough()).min(1).max(12) });
    const keys = rawKeys.parse(this.json(await this.request('/.well-known/jwks.json', signal)));
    const { payload, protectedHeader } = await jwtVerify(token.access_token, createLocalJWKSet(keys as JSONWebKeySet),
      { issuer, audience, typ: 'at+jwt', algorithms: ['RS256'] });
    const auth = claims.extend({ client_id: z.literal(clientId) }).parse(payload);
    const now = Date.now();
    const absolute = previous?.absolute ?? (auth.iat + 30 * 86_400) * 1000;
    if (!protectedHeader.kid || auth.exp <= auth.iat || auth.exp - auth.iat > 600 || auth.iat * 1000 > now + 2000 ||
      absolute <= now || previous && (previous.sub !== auth.sub || previous.grant !== auth.grant_id ||
      previous.family !== auth.family_id || previous.refresh === token.refresh_token)) throw new LapseFailure('PLUGIN_RESPONSE');
    const identity = z.object({ subject: z.literal(auth.sub), issuer: z.literal(issuer) });
    identity.parse(this.json(await this.request('/integrations/v1/identity', signal, 'Bearer ' + token.access_token)));
    return { access: token.access_token, refresh: token.refresh_token, sub: auth.sub, grant: auth.grant_id, family: auth.family_id,
      expires: auth.exp * 1000, absolute };
  }

  async revoke(credential: Credential) {
    try {
      return (await this.request('/oauth/revoke', AbortSignal.timeout(2500), this.basic(), { token: credential.refresh })).status === 200;
    } catch { return false; }
  }

  private project(item: z.output<typeof providerItem>, range?: { from: string; to: string }): Result['items'][number] {
    const base = { id: item.id, name: publicText(item.name), category: item.category ? publicText(item.category) : 'Uncategorized', version: item.version };
    if (item.itemKind !== 'EVENT') return { ...base, expiryType: item.expiryType, effectiveExpiryDate: item.effectiveExpiryDate,
      renewalMode: item.renewalMode, canRenew: item.canRenew };
    const candidates = [...item.currentOccurrences, item.nextOccurrence, item.anchorOccurrence].filter(value => value !== null);
    const selected = range ? candidates.find(value => value.startDate <= range.to && value.endDate >= range.from) : candidates[0];
    return { ...base, expiryType: null, effectiveExpiryDate: null, renewalMode: null, canRenew: false, event: {
      date: selected?.startDate ?? null, startsAt: selected?.startsAt ?? null, timezone: item.event.timezone,
      allDay: item.event.allDay, status: item.eventStatus,
    } };
  }

  async read(credential: Credential, call: Call, timezone: string, signal: AbortSignal): Promise<Result> {
    const bearer = 'Bearer ' + credential.access;
    const query = new URLSearchParams({ timezone });
    if (call.tool === 'lapse.items.get') {
      const response = await this.request('/integrations/v1/items/' + call.args.itemId + '?' + query, signal, bearer);
      if (response.status === 404) throw new LapseFailure('PLUGIN_ITEM');
      const item = providerItem.parse(this.json(response));
      if (item.id !== call.args.itemId) throw new LapseFailure('PLUGIN_RESPONSE');
      return resultView.parse({ items: [this.project(item)], total: 1, hasMore: false });
    }
    if (call.tool !== 'lapse.items.list' && call.tool !== 'lapse.items.upcoming' && call.tool !== 'lapse.items.summary') {
      throw new LapseFailure('PLUGIN_SCOPE');
    }
    const list = call.tool === 'lapse.items.list' ? call.args : null;
    const range = call.tool === 'lapse.items.list' ? null : call.args;
    const kind = call.args.kind ?? (range ? 'EXPIRATION' : 'ALL');
    query.set('kind', kind);
    query.set('limit', '20');
    if (range) {
      query.set('from', range.from);
      query.set('to', range.to);
      if (range.categoryId) query.set('categoryId', String(range.categoryId));
    }
    const items = new Map<string, Result['items'][number]>();
    const visited = new Set<string>();
    const requested = (list?.offset ?? 0) + (list?.limit ?? 20);
    let cursor: string | null = null;
    for (let i = 0; i < 4; i++) {
      const data = page.parse(this.json(await this.request('/integrations/v1/items?' + query, signal, bearer)));
      for (const item of data.items) {
        if (kind !== 'ALL' && (item.itemKind ?? 'EXPIRATION') !== kind ||
          range?.categoryId && item.categoryId !== range.categoryId ||
          range && item.itemKind !== 'EVENT' && (!item.effectiveExpiryDate || item.effectiveExpiryDate < range.from || item.effectiveExpiryDate > range.to)) {
          throw new LapseFailure('PLUGIN_RESPONSE');
        }
        items.set(item.id, this.project(item, range ?? undefined));
      }
      cursor = data.nextCursor;
      if (cursor && visited.has(cursor)) throw new LapseFailure('PLUGIN_RESPONSE');
      if (!cursor || items.size >= requested) break;
      visited.add(cursor);
      query.set('cursor', cursor);
    }
    const from = range ? { from: range.from, to: range.to } : {};
    return resultView.parse({ ...from, items: [...items.values()].slice(list?.offset ?? 0, requested),
      total: items.size, hasMore: cursor !== null || items.size > requested });
  }
}
