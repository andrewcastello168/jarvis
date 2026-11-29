const assert = require('node:assert/strict');
const { after, before, test } = require('node:test');
const { createHash, randomBytes } = require('node:crypto');
const knex = require('knex');
const { SignJWT, decodeJwt } = require('jose');
const { createApp } = require('../dist/app');
const { readConfig } = require('../dist/config');

const local = require('../knexfile.cjs');
const schema = `jarvis_test_${randomBytes(8).toString('hex')}`;
const config = readConfig({
  JARVIS_JWT_SECRET: randomBytes(32).toString('hex'),
  JARVIS_WEB_ORIGINS: 'http://localhost:8088,https://jarvis.example.test',
});
const origin = 'http://localhost:8088';
let db;
let admin;
let app;
let base;
let created = false;
let migrated = false;

before(async () => {
  assert.equal(local.connection.host, '127.0.0.1');
  assert.equal(local.connection.database, 'jarvis_dev');
  admin = knex(local);
  await admin.raw('create schema ??', [schema]);
  created = true;
  db = knex({ ...local, searchPath: [schema], migrations: { ...local.migrations, schemaName: schema } });
  const [, files] = await db.migrate.up({ name: '202611280001_phase_1b_accounts.cjs' });
  migrated = true;
  assert.deepEqual(files, ['202611280001_phase_1b_accounts.cjs']);
  app = await createApp(db, config, true);
  await app.listen(0, '127.0.0.1');
  base = await app.getUrl();
});

after(async () => {
  try {
    if (app) await app.close();
    if (migrated) {
      const [, files] = await db.migrate.rollback();
      assert.deepEqual(files, ['202611280001_phase_1b_accounts.cjs']);
      assert.deepEqual(await tables(), ['jarvis_knex_migrations', 'jarvis_knex_migrations_lock']);
    }
  } finally {
    if (db) await db.destroy();
    if (admin) {
      try { if (created) await admin.raw('drop schema if exists ?? cascade', [schema]); }
      finally { await admin.destroy(); }
    }
  }
});

async function tables() {
  return (await admin('pg_tables').where({ schemaname: schema }).orderBy('tablename').pluck('tablename'));
}

async function request(path, { method = 'GET', payload, token, from, cookie } = {}) {
  const response = await fetch(base + path, {
    method,
    headers: {
      ...(payload !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(from ? { Origin: from } : {}),
      ...(cookie ? { Cookie: cookie } : {}),
    },
    body: payload === undefined ? undefined : JSON.stringify(payload),
  });
  return { status: response.status, value: response.status === 204 ? null : await response.json(), headers: response.headers };
}

const password = 'test-password-only';
const post = (path, payload, extra) => request(path, { ...extra, method: 'POST', payload });
const patch = (path, payload, token) => request(path, { method: 'PATCH', payload, token });
const signUp = (email, extra) => post('/auth/register', { email, password, displayName: 'Test Member' }, extra);
const signIn = (email, supplied = password) => post('/auth/login', { email, password: supplied });

test('migrations create only JARVIS tables and dedicated Knex metadata', async () => {
  assert.deepEqual(await tables(), [
    'jarvis_goals', 'jarvis_interests', 'jarvis_knex_migrations', 'jarvis_knex_migrations_lock',
    'jarvis_preferences', 'jarvis_profiles', 'jarvis_sessions', 'jarvis_users',
  ]);
});

test('real registration, normalized email constraints, password and refresh hashing, and login', async () => {
  const result = await signUp('  Member@Example.test  ');
  assert.equal(result.status, 201);
  const { userId, accessToken, refreshToken } = result.value;
  assert.deepEqual(Object.keys(result.value).sort(), ['accessToken', 'refreshToken', 'userId']);
  assert.equal(result.headers.get('cache-control'), 'no-store');
  const identity = decodeJwt(accessToken);
  assert.equal(identity.exp - identity.iat, config.accessTtl);
  const account = await request('/auth/me', { token: accessToken });
  assert.equal(account.value.email, 'member@example.test');
  assert.equal(account.value.id, userId);
  assert.deepEqual(Object.keys(account.value).sort(), ['createdAt', 'email', 'id']);
  const user = await db('jarvis_users').where({ id: userId }).first();
  assert.match(user.password_hash, /^argon2id-v1\$/);
  assert.ok(!user.password_hash.includes(password));
  const session = await db('jarvis_sessions').where({ user_id: userId }).first();
  assert.equal(session.refresh_token_hash, createHash('sha256').update(refreshToken).digest('hex'));
  assert.equal((await signUp('MEMBER@EXAMPLE.TEST')).status, 409);
  assert.equal((await signIn('member@example.test', 'incorrect-pass')).value.error.code, 'INVALID_CREDENTIALS');
  assert.equal((await signIn(' MEMBER@EXAMPLE.TEST ')).status, 200);
  assert.equal((await request('/auth/me')).status, 401);
  assert.equal((await request('/profile', { token: 'invalid' })).status, 401);
  assert.equal((await post('/auth/register', { email: 'bad', password: 'short', displayName: ' ' })).value.error.code, 'VALIDATION_ERROR');
});

test('expired access, refresh rotation, replay revocation, and independent device families', async () => {
  const first = (await signUp('rotation@example.test')).value;
  const second = (await signIn('rotation@example.test')).value;
  const claims = decodeJwt(first.accessToken);
  const expired = await new SignJWT({ sid: claims.sid }).setProtectedHeader({ alg: 'HS256', typ: 'JWT' })
    .setSubject(claims.sub).setIssuer(claims.iss).setAudience(claims.aud).setIssuedAt().setExpirationTime(Math.floor(Date.now() / 1000) - 1)
    .sign(config.jwtSecret);
  assert.equal((await request('/auth/me', { token: expired })).status, 401);

  const next = await post('/auth/refresh', { refreshToken: first.refreshToken });
  assert.equal(next.status, 200);
  assert.notEqual(next.value.refreshToken, first.refreshToken);
  assert.equal(decodeJwt(next.value.accessToken).sid, claims.sid);
  assert.equal((await request('/auth/me', { token: next.value.accessToken })).status, 200);
  assert.equal((await post('/auth/refresh', { refreshToken: first.refreshToken })).status, 401);
  assert.equal((await request('/auth/me', { token: next.value.accessToken })).status, 401);
  assert.equal((await post('/auth/refresh', { refreshToken: next.value.refreshToken })).status, 401);
  assert.equal((await request('/auth/me', { token: second.accessToken })).status, 200);
  await db('jarvis_sessions').where({ family_id: decodeJwt(second.accessToken).sid }).update({ expires_at: new Date(Date.now() - 1000) });
  assert.equal((await post('/auth/refresh', { refreshToken: second.refreshToken })).status, 401);
  assert.equal((await request('/auth/me', { token: second.accessToken })).status, 401);
});

test('concurrent refresh publishes one successor and commits reuse revocation atomically', async () => {
  const { refreshToken, userId } = (await signUp('concurrent@example.test')).value;
  const results = await Promise.all([
    post('/auth/refresh', { refreshToken }), post('/auth/refresh', { refreshToken }),
  ]);
  assert.deepEqual(results.map(item => item.status).sort(), [200, 401]);
  const issued = results.find(item => item.status === 200).value;
  const rows = await db('jarvis_sessions').where({ user_id: userId });
  assert.equal(rows.length, 2);
  assert.ok(rows.every(row => row.revoked_at));
  assert.equal((await request('/auth/me', { token: issued.accessToken })).status, 401);
  assert.equal((await post('/auth/refresh', { refreshToken: issued.refreshToken })).status, 401);
});

test('device-only logout and logout all revoke access and refresh on the intended devices', async () => {
  const first = (await signUp('logout@example.test')).value;
  const second = (await signIn('logout@example.test')).value;
  const third = (await signIn('logout@example.test')).value;
  assert.equal((await post('/auth/logout', { refreshToken: first.refreshToken })).status, 204);
  assert.equal((await request('/auth/me', { token: first.accessToken })).status, 401);
  assert.equal((await request('/auth/me', { token: second.accessToken })).status, 200);
  assert.equal((await post('/auth/logout-all', undefined, { token: second.accessToken })).status, 204);
  for (const session of [first, second, third]) {
    assert.equal((await request('/auth/me', { token: session.accessToken })).status, 401);
    assert.equal((await post('/auth/refresh', { refreshToken: session.refreshToken })).status, 401);
  }
});

test('browser refresh transport is HttpOnly and rejects cross-origin or body-token requests', async () => {
  assert.equal((await signUp('blocked@example.test', { from: 'https://unexpected.example.test' })).status, 403);
  const member = await signUp('browser@example.test', { from: origin });
  assert.equal(member.status, 201);
  assert.equal(member.headers.get('access-control-allow-origin'), origin);
  assert.equal(member.headers.get('access-control-allow-credentials'), 'true');
  const cookie = member.headers.get('set-cookie');
  assert.match(cookie, /HttpOnly/);
  assert.match(cookie, /SameSite=Strict/);
  assert.match(cookie, /Path=\/auth/);
  assert.ok(!Object.hasOwn(member.value, 'refreshToken'));
  assert.equal((await post('/auth/refresh', {}, { cookie: cookie.split(';')[0] })).status, 401);
  assert.equal((await post('/auth/refresh', { refreshToken: 'untrusted-body' }, { from: origin })).value.error.code, 'COOKIE_REQUIRED');
  const next = await post('/auth/refresh', {}, { from: origin, cookie: cookie.split(';')[0] });
  assert.equal(next.status, 200);
  assert.ok(!Object.hasOwn(next.value, 'refreshToken'));
  assert.notEqual(next.headers.get('set-cookie').split(';')[0], cookie.split(';')[0]);
  const removed = await post('/auth/logout', {}, { from: origin, cookie: next.headers.get('set-cookie').split(';')[0] });
  assert.equal(removed.status, 204);
  assert.match(removed.headers.get('set-cookie'), /^jarvis_refresh=;/);
  const secure = await signUp('secure-cookie@example.test', { from: 'https://jarvis.example.test' });
  assert.equal(secure.status, 201);
  assert.match(secure.headers.get('set-cookie'), /; Secure/);
});

test('transactional onboarding, user-scoped personal edits and nested preference persistence', async () => {
  const { accessToken: token } = (await signUp('personal@example.test')).value;
  const { accessToken: other } = (await signUp('other@example.test')).value;
  const body = { displayName: 'Avery', timezone: 'Asia/Bangkok', language: 'Bahasa Indonesia', interests: ['Art', 'Travel'], goals: ['Read more'] };
  const invalid = await post('/profile/onboarding', { ...body, interests: ['Art', ' art '] }, { token });
  assert.equal(invalid.status, 400);
  assert.equal((await request('/profile', { token })).value.onboardedAt, null);
  assert.deepEqual((await request('/interests', { token })).value, []);
  const onboarding = await post('/profile/onboarding', body, { token });
  assert.equal(onboarding.status, 200);
  assert.ok(onboarding.value.onboardedAt);
  await post('/profile/onboarding', body, { token });
  assert.equal((await request('/interests', { token })).value.length, 2);
  assert.equal((await request('/goals', { token })).value.length, 1);
  assert.deepEqual((await request('/goals', { token: other })).value, []);
  assert.equal((await patch('/profile', { userId: 'attempted-owner-override' }, token)).status, 400);
  const profile = await patch('/profile', { displayName: 'Casey', occupation: 'Artist', description: 'Likes early mornings' }, token);
  assert.equal(profile.value.timezone, 'Asia/Bangkok');
  assert.equal(profile.value.occupation, 'Artist');
  assert.equal((await request('/profile', { token: other })).value.displayName, 'Test Member');

  const added = await post('/interests', { topic: 'Science', priority: 5 }, { token });
  assert.equal(added.status, 201);
  assert.equal((await post('/interests', { topic: ' science ' }, { token })).status, 409);
  const interestPath = `/interests/${added.value.id}`;
  assert.equal((await patch(interestPath, { active: false }, other)).status, 404);
  assert.equal((await request(interestPath, { method: 'DELETE', token: other })).status, 404);
  assert.equal((await patch(interestPath, { topic: 'Nature', active: false }, token)).value.active, false);
  assert.equal((await request(interestPath, { method: 'DELETE', token })).status, 204);

  const goal = await post('/goals', { title: 'Practice drawing', targetDate: '2027-06-01' }, { token });
  assert.equal(goal.value.targetDate, '2027-06-01');
  const goalPath = `/goals/${goal.value.id}`;
  assert.equal((await patch(goalPath, { status: 'completed' }, other)).status, 404);
  assert.equal((await request(goalPath, { method: 'DELETE', token: other })).status, 404);
  assert.equal((await patch(goalPath, { status: 'completed', targetDate: null }, token)).value.targetDate, null);
  assert.equal((await request(goalPath, { method: 'DELETE', token })).status, 204);

  await Promise.all([
    patch('/preferences', { theme: 'light', notifications: { briefing: true } }, token),
    patch('/preferences', { notifications: { reminders: true }, privacy: { personalization: false }, discovery: { explore: false } }, token),
  ]);
  const prefs = (await request('/preferences', { token })).value;
  assert.equal(prefs.notifications.briefing, true);
  assert.equal(prefs.notifications.reminders, true);
  assert.equal(prefs.notifications.briefingTime, '07:00');
  assert.equal(prefs.notifications.push, false);
  assert.equal(prefs.theme, 'light');
  assert.equal(prefs.privacy.personalization, false);
  assert.equal(prefs.discovery.explore, false);
  assert.equal((await request('/preferences', { token: other })).value.theme, 'dark');
});

test('login rate limiting returns a consistent error and retry window', async () => {
  await signUp('rate@example.test');
  for (let index = 0; index < 5; index++) assert.equal((await signIn('rate@example.test', 'bad-password')).status, 401);
  const limited = await signIn('RATE@example.test');
  assert.equal(limited.status, 429);
  assert.equal(limited.value.error.code, 'RATE_LIMITED');
  assert.ok(Number(limited.headers.get('retry-after')) > 0);
});
