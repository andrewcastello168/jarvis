const assert = require('node:assert/strict');
const { createHash, randomBytes, randomUUID } = require('node:crypto');
const { before, after, test } = require('node:test');
const { exportJWK, generateKeyPair, SignJWT } = require('jose');
const knex = require('knex');
const { createApp } = require('../dist/app');
const { readConfig } = require('../dist/config');
const { LiveLapse, audience } = require('../dist/plugins/lapse-live');
const { LapseLink } = require('../dist/plugins/lapse-link');
const { PluginService } = require('../dist/plugins/service');
const { parseTool } = require('../dist/plugins/routing');

const local = require('../knexfile.cjs');
const schema = 'jarvis_live_test_' + randomBytes(6).toString('hex');
const migration = '202612060013_lapse_live.cjs';
const issuer = 'https://api.lapse.example.com';
const callback = 'https://api.jarvis.example.com/oauth/lapse/callback';
const webReturn = 'https://jarvis.example.com/integration/lapse';
const nonce = () => randomBytes(32).toString('base64url');
const secret = nonce();
const clientId = 'jarvis-fixture';
const env = {
  JARVIS_JWT_SECRET: randomBytes(32).toString('hex'), JARVIS_PLUGIN_KEY: randomBytes(32).toString('hex'),
  JARVIS_LAPSE_MODE: 'live', JARVIS_LAPSE_ISSUER: issuer, JARVIS_LAPSE_REDIRECT_URI: callback,
  JARVIS_LAPSE_WEB_RETURN_URL: webReturn, JARVIS_LAPSE_CLIENT_ID: clientId, JARVIS_LAPSE_CLIENT_SECRET: secret,
  JARVIS_LAPSE_MOCK_WRITES: 'true', JARVIS_PLUGIN_REQUESTS_PER_MINUTE: '30',
};

const credential = { sub: randomUUID(), grant: randomUUID(), family: randomUUID(), refresh: nonce() };
const expiration = { id: randomUUID(), itemKind: 'EXPIRATION', name: 'Fixture renewal', categoryId: 71, category: 'Services',
  version: 'a'.repeat(64), expiryType: 'ONCE', effectiveExpiryDate: '2027-01-15', renewalMode: null, canRenew: false };
const occurrence = { startDate: '2027-01-12', endDate: '2027-01-12', startsAt: '2027-01-12T02:00:00.000Z' };
const meeting = { id: randomUUID(), itemKind: 'EVENT', name: 'Fixture meeting', categoryId: 72, category: null,
  version: 'b'.repeat(64), eventStatus: 'UPCOMING', currentOccurrences: [], nextOccurrence: occurrence, anchorOccurrence: null,
  event: { allDay: false, timezone: 'Asia/Jakarta', meetingUrl: 'https://example.com/private-fixture' },
  notes: 'Private fixture excluded from JARVIS projections' };
const pageQueries = [];
const grants = new Map();
let admin, db, app, base, owner, stranger, secondSession, keys, jwk;
let lastAccess, badIdentity = false, revoked = false, loseRefresh = false, exchangeCount = 0, refreshCount = 0, resourceCount = 0, revokeCount = 0;
let pauseRefresh, refreshStarted;
const response = (status, json) => ({ status, headers: {}, body: json === undefined ? null : Buffer.from(JSON.stringify(json)) });

async function transport(url, headers, signal, body) {
  signal.throwIfAborted();
  assert.equal(url.origin, issuer);
  if (url.pathname === '/.well-known/oauth-authorization-server') return response(200, {
    issuer, jwks_uri: issuer + '/.well-known/jwks.json', authorization_endpoint: issuer + '/oauth/authorize',
    token_endpoint: issuer + '/oauth/token', revocation_endpoint: issuer + '/oauth/revoke', authorization_response_iss_parameter_supported: true,
  });
  if (url.pathname === '/.well-known/jwks.json') return response(200, { keys: [jwk] });
  if (url.pathname === '/oauth/token' || url.pathname === '/oauth/revoke') {
    assert.equal(headers.Authorization, 'Basic ' + Buffer.from(clientId + ':' + secret).toString('base64'));
    const form = new URLSearchParams(body);
    if (url.pathname === '/oauth/revoke') {
      revokeCount++;
      assert.equal(form.get('token'), credential.refresh);
      revoked = true;
      return response(200);
    }
    if (form.get('grant_type') === 'authorization_code') {
      exchangeCount++;
      const code = form.get('code');
      assert.equal(form.get('redirect_uri'), callback);
      assert.equal(createHash('sha256').update(form.get('code_verifier')).digest('base64url'), grants.get(code));
      grants.delete(code);
      revoked = false;
    } else {
      refreshCount++;
      assert.equal(form.get('grant_type'), 'refresh_token');
      assert.equal(form.get('refresh_token'), credential.refresh);
      refreshStarted?.();
      await pauseRefresh;
      credential.refresh = nonce();
      if (loseRefresh) throw new Error('Lost simulated provider response');
    }
    lastAccess = await new SignJWT({ client_id: clientId, scope: 'items:read', grant_id: credential.grant, family_id: credential.family })
      .setProtectedHeader({ alg: 'RS256', kid: jwk.kid, typ: 'at+jwt' }).setIssuer(issuer).setAudience(audience)
      .setSubject(credential.sub).setJti(randomUUID()).setIssuedAt().setExpirationTime('10m').sign(keys.privateKey);
    return response(200, { access_token: lastAccess, refresh_token: credential.refresh, token_type: 'Bearer', expires_in: 600, scope: 'items:read' });
  }
  resourceCount++;
  if (revoked) return response(401);
  assert.equal(headers.Authorization, 'Bearer ' + lastAccess);
  if (url.pathname === '/integrations/v1/identity') return response(200, { issuer, subject: badIdentity ? randomUUID() : credential.sub });
  if (url.pathname.startsWith('/integrations/v1/items/')) return response(200, expiration);
  assert.equal(url.pathname, '/integrations/v1/items');
  pageQueries.push(Object.fromEntries(url.searchParams));
  if (!url.searchParams.get('cursor')) return response(200, { items: [], nextCursor: 'next-page' });
  assert.equal(url.searchParams.get('cursor'), 'next-page');
  const kind = url.searchParams.get('kind');
  return response(200, { items: kind === 'ALL' ? [expiration, meeting] : kind === 'EVENT' ? [meeting] : [expiration], nextCursor: null });
}

async function request(path, user, method = 'GET', body, status = 200) {
  const res = await fetch(base + path, { method, redirect: 'manual', headers: {
    ...(user ? { Authorization: 'Bearer ' + user.accessToken } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}),
  }, body: body ? JSON.stringify(body) : undefined });
  assert.equal(res.status, status);
  const type = res.headers.get('content-type') ?? '';
  if (status === 303) return res.headers.get('location');
  if (type.includes('ndjson')) return (await res.text()).trim().split('\n').map(line => JSON.parse(line));
  if (type.includes('json')) return res.json();
  return res.text();
}
async function account(email) {
  const user = await request('/auth/register', null, 'POST', { email, password: 'local-fixture-only', displayName: 'Lapse fixture' }, 201);
  await request('/profile/onboarding', user, 'POST', { displayName: 'Lapse fixture', timezone: 'Asia/Jakarta', language: 'English', interests: [], goals: [] });
  return user;
}
async function begin(user, surface = 'web') {
  const started = await request('/plugins/lapse/link', user, 'POST', { surface });
  const url = new URL(started.authorizationUrl);
  const code = nonce();
  assert.equal(url.origin, issuer);
  assert.equal(url.searchParams.get('resource'), audience);
  assert.equal(url.searchParams.get('scope'), 'items:read');
  assert.equal(url.searchParams.get('code_challenge_method'), 'S256');
  assert.equal(url.searchParams.get('redirect_uri'), callback);
  grants.set(code, url.searchParams.get('code_challenge'));
  return new URLSearchParams({ code, state: url.searchParams.get('state'), iss: issuer });
}
const complete = async (query, status = 303) => request('/oauth/lapse/callback?' + query, null, 'GET', undefined, status);
const finish = async (user, link, status = 200) => request('/plugins/lapse/link/finish', user, 'POST', { link }, status);
const handoff = async user => new URL(await complete(await begin(user))).searchParams.get('link');
const action = (user, tool, args = {}, status = 202) =>
  request('/plugins/lapse/actions', user, 'POST', { tool, args, requestId: randomUUID() }, status);
const permission = (scope, granted, status = 200) => request('/plugins/lapse/permissions/' + encodeURIComponent(scope), owner, 'PATCH', { granted }, status);
const active = () => db('jarvis_plugin_connections').where({ mode: 'live', state: 'active' });
async function forceRefresh() {
  const link = app.get(LapseLink);
  const row = await active().first();
  await active().where({ id: row.id }).update({ credential_ciphertext: link.encoded(row, { ...link.saved(row), expires: Date.now() }) });
}

before(async () => {
  assert.equal(local.connection.host, '127.0.0.1');
  assert.equal(local.connection.database, 'jarvis_dev');
  keys = await generateKeyPair('RS256');
  jwk = { ...await exportJWK(keys.publicKey), kid: 'fixture', alg: 'RS256', use: 'sig' };
  admin = knex(local);
  await admin.raw('create schema ??', [schema]);
  db = knex({ ...local, searchPath: [schema], migrations: { ...local.migrations, schemaName: schema } });
  await db.migrate.latest();
  app = await createApp(db, readConfig(env), true);
  app.get(LiveLapse).http = transport;
  await app.listen(0, '127.0.0.1');
  base = await app.getUrl();
  owner = await account('lapse-live-owner@example.test');
  stranger = await account('lapse-live-stranger@example.test');
  secondSession = await request('/auth/login', null, 'POST', { email: 'lapse-live-owner@example.test', password: 'local-fixture-only' });
});
after(async () => {
  try {
    if (app) await app.close();
    if (db) {
      if (await active().first()) {
        await assert.rejects(db.migrate.down({ name: migration }), /Unlink active/);
        await active().update({ state: 'revoked', revoked_at: new Date(), credential_ciphertext: null });
      }
      assert.deepEqual((await db.migrate.down({ name: migration }))[1], [migration]);
      assert.equal(await db.schema.hasTable('jarvis_lapse_link_attempts'), false);
      assert.equal(await db.schema.hasColumn('jarvis_plugin_connections', 'refresh_fence'), false);
    }
  } finally {
    if (db) await db.destroy();
    if (admin) {
      await admin.raw('drop schema if exists ?? cascade', [schema]);
      await admin.destroy();
    }
  }
});

test('configuration permits a fixed public HTTPS callback only', async () => {
  assert.throws(() => readConfig({ ...env, JARVIS_LAPSE_ISSUER: 'https://127.0.0.1' }), /approved HTTPS/);
  assert.throws(() => readConfig({ ...env, JARVIS_LAPSE_REDIRECT_URI: callback + '?redirect=elsewhere' }), /exact HTTPS/);
  assert.equal(readConfig({ ...env, JARVIS_LAPSE_MODE: 'disabled' }).plugins.live, null);
});

test('state is single-use, callback issuer is exact, failure returns to the app without credentials', async () => {
  const wrong = await begin(stranger);
  wrong.set('iss', issuer + '.invalid');
  await complete(wrong, 400);
  wrong.set('iss', issuer);
  await complete(wrong, 400);
  assert.equal(exchangeCount, 0);
  const expired = await begin(stranger);
  await db('jarvis_lapse_link_attempts').whereNotNull('verifier').update({ expires_at: new Date(Date.now() - 1) });
  await complete(expired, 400);
  const native = await begin(stranger, 'native');
  native.delete('code');
  native.set('error', 'access_denied');
  assert.match(await complete(native, 200), /jarvis:\/\/\/integration\/lapse\?status=denied/);
  badIdentity = true;
  const failure = new URL(await complete(await begin(stranger)));
  assert.equal(failure.href, webReturn + '?status=failed');
  badIdentity = false;
});

test('PKCE, identity verification and handoff bind the original user and session', async () => {
  const query = await begin(owner);
  const pending = await request('/plugins/lapse', owner);
  assert.equal(pending.connectionState, 'pending');
  const redirect = new URL(await complete(query));
  assert.equal(redirect.origin + redirect.pathname, webReturn);
  assert.deepEqual([...redirect.searchParams.keys()], ['link']);
  await complete(query, 400);
  const link = redirect.searchParams.get('link');
  await finish(stranger, link, 400);
  await finish(secondSession, link, 400);
  assert.deepEqual(await finish(owner, link), { state: 'connected', mode: 'live' });
  await finish(owner, link, 400);
  const row = await active().first();
  assert.ok(row.credential_ciphertext);
  assert.ok(!row.credential_ciphertext.includes(credential.refresh));
  assert.ok(!row.credential_ciphertext.includes(lastAccess));
  assert.ok(!row.external_identity.includes(credential.sub));
  const detail = await request('/plugins/lapse', owner);
  assert.deepEqual(detail.permissions.filter(p => p.granted).map(p => p.scope), ['items:read']);
  assert.equal(detail.permissions.find(p => p.scope === 'items:create').available, false);
  assert.equal((await request('/plugins/lapse', stranger)).connected, false);
  await request('/plugins/lapse/connect', owner, 'POST', { mode: 'mock' }, 503);
});

test('Assistant persists minimized read-only event results with bounded empty-page pagination', async () => {
  const args = { kind: 'EVENT', from: '2027-01-01', to: '2027-01-31' };
  const result = await action(owner, 'lapse.items.upcoming', args);
  assert.equal(result.state, 'succeeded');
  assert.equal(result.mode, 'live');
  assert.equal(result.result.items[0].event.date, '2027-01-12');
  const [first, second] = pageQueries.slice(-2);
  assert.deepEqual(first, { ...args, timezone: 'Asia/Jakarta', limit: '20' });
  assert.deepEqual(second, { ...first, cursor: 'next-page' });
  assert.doesNotMatch(JSON.stringify(result), /private-fixture|Private fixture/);
  await request('/plugin-actions/' + result.id, stranger, 'GET', undefined, 404);
  await permission('items:create', true, 403);
  await action(owner, 'lapse.items.create', { itemName: 'Blocked', mcId: 1, expiryType: 'NEVER' }, 403);
  const chat = await request('/conversations', owner, 'POST', {}, 201);
  const events = await request('/ai/chat', owner, 'POST', {
    conversationId: chat.id, message: 'Show my Lapse events from 2027-01-01 to 2027-01-31', requestId: randomUUID(),
  });
  assert.equal(events.find(e => e.type === 'tool')?.activity.result.items[0].name, meeting.name);
  const calls = resourceCount;
  const stored = await request('/conversations/' + chat.id, owner);
  assert.match(JSON.stringify(stored), /Fixture meeting/);
  assert.equal(resourceCount, calls);
  assert.equal(parseTool('Apa saja jadwal rapat minggu depan?', '2027-01-01', true).args.kind, 'EVENT');
  assert.equal(parseTool('What expires next month?', '2026-12-01', true).args.categoryId, undefined);
});

test('briefing is separately authorized and opt-out immediately hides its projection', async () => {
  await db('jarvis_preferences').where({ user_id: (await active().first()).user_id })
    .update({ notifications: JSON.stringify({ briefing: true }) });
  const engine = app.get(PluginService);
  const user = (await active().first()).user_id;
  const brief = () => engine.briefing(user, randomUUID(), '2027-01-01', '2027-01-31', new AbortController().signal, new Date());
  assert.equal(await brief(), undefined);
  await permission('briefing:read', true);
  const id = await brief();
  assert.equal((await engine.briefingView(user, id)).result.items.length, 2);
  await permission('briefing:read', false);
  assert.equal(await engine.briefingView(user, id), null);
});

test('one refresh runs across concurrent reads and a lost response requires relink without replay', async () => {
  await forceRefresh();
  const started = new Promise(resolve => { refreshStarted = resolve; });
  let resume;
  pauseRefresh = new Promise(resolve => { resume = resolve; });
  const first = action(owner, 'lapse.items.get', { itemId: expiration.id });
  await started;
  try {
    const second = await action(owner, 'lapse.items.get', { itemId: expiration.id });
    assert.equal(second.code, 'PLUGIN_BUSY');
  } finally {
    resume();
  }
  assert.equal((await first).state, 'succeeded');
  assert.equal(refreshCount, 1);
  pauseRefresh = undefined;
  refreshStarted = undefined;
  await forceRefresh();
  loseRefresh = true;
  assert.equal((await action(owner, 'lapse.items.list')).code, 'PLUGIN_RELINK');
  assert.equal((await request('/plugins/lapse', owner)).connectionState, 'expired');
  await action(owner, 'lapse.items.list', {}, 409);
  assert.equal(refreshCount, 2);
  loseRefresh = false;
});

test('provider revocation hides stored results, while explicit unlink attempts remote revocation once', async () => {
  await finish(owner, await handoff(owner));
  const result = await action(owner, 'lapse.items.list');
  revoked = true;
  assert.equal((await action(owner, 'lapse.items.list')).code, 'PLUGIN_RELINK');
  assert.equal((await request('/plugin-actions/' + result.id, owner)).dataAvailable, false);
  await finish(owner, await handoff(owner));
  assert.deepEqual(await request('/plugins/lapse/connection', owner, 'DELETE'), { state: 'disconnected', remoteRevocation: 'confirmed' });
  assert.equal(revokeCount, 1);
  await request('/plugins/lapse/connection', owner, 'DELETE', undefined, 204);
  assert.equal(revokeCount, 1);
});
