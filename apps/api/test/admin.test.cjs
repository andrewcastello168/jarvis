const assert = require('node:assert/strict');
const { randomBytes, randomUUID } = require('node:crypto');
const { readFileSync } = require('node:fs');
const { after, before, test } = require('node:test');
const knex = require('knex');
const { createApp } = require('../dist/app');
const { readConfig } = require('../dist/config');
const { BrainService } = require('../dist/ai/service');
const { provisionOwner } = require('../dist/admin/security');
const { scheduled } = require('../dist/internal/schedules');
const local = require('../knexfile.cjs');
const schema = 'jarvis_admin_test_' + randomBytes(6).toString('hex');
const secret = () => randomBytes(32).toString('hex');
const config = readConfig({ JARVIS_JWT_SECRET: secret(), JARVIS_CREDENTIAL_KEY: secret(), JARVIS_AI_MODE: 'mock' });
const password = secret();
let root, db, app, origin, owner, admin, member;
const localFetch = fetch;
async function request(account, path, method = 'GET', body, status = 200) {
  const res = await localFetch(origin + path, {
    method,
    headers: { 'Content-Type': 'application/json', ...(account && { Authorization: 'Bearer ' + account.accessToken }) },
    body: JSON.stringify(body),
  });
  assert.equal(res.status, status, method + ' ' + path);
  return status === 204 ? null : res.json();
}
const signup = (name, status = 201) =>
  request(null, '/auth/register', 'POST', { displayName: name, email: name + '@example.test', password }, status);
const login = (name) => request(null, '/auth/login', 'POST', { email: name + '@example.test', password });
const change = (actor, target, body, status) => request(actor, '/admin/users/' + target.userId, 'PATCH', body, status);
const complete = (user) =>
  app
    .get(BrainService)
    .complete(
      {
        purpose: 'daily_briefing',
        userId: user.userId,
        requestId: randomUUID(),
        messages: [{ role: 'user', content: 'Private test input' }],
      },
      AbortSignal.timeout(3000),
    );

before(async () => {
  assert.equal(local.connection.host, '127.0.0.1');
  assert.equal(local.connection.database, 'jarvis_dev');
  root = knex(local);
  await root.raw('create schema ??', [schema]);
  db = knex({ ...local, searchPath: [schema], migrations: { ...local.migrations, schemaName: schema } });
  await db.migrate.latest();
  app = await createApp(db, config, true);
  await app.listen(0, '127.0.0.1');
  origin = await app.getUrl();
  owner = await signup('owner');
  member = await signup('member');
  admin = await signup('staff');
});
after(async () => {
  await app?.close();
  await db?.destroy();
  await root?.raw('drop schema if exists ?? cascade', [schema]);
  await root?.destroy();
});

test('no privileged registration, one verified bootstrap even with simultaneous attempts, revocation and owner protection', async () => {
  await request(owner, '/admin/users', 'GET', undefined, 403);
  await assert.rejects(provisionOwner(db, owner.userId, 'owner@example.test', secret()));
  await assert.rejects(provisionOwner(db, member.userId, 'owner@example.test', password));
  await assert.rejects(
    db('jarvis_users').where({ id: member.userId }).update({ role: 'owner' }),
    /Owner provisioning required/,
  );
  const attempts = await Promise.allSettled(
    [1, 2].map(() => provisionOwner(db, owner.userId, 'owner@example.test', password)),
  );
  assert.equal(attempts.filter((x) => x.status === 'fulfilled').length, 1);
  assert.equal((await db('jarvis_admin_audit').where({ action: 'owner.provisioned' })).length, 1);
  await request(owner, '/admin/users', 'GET', undefined, 401);
  owner = await login('owner');
  await change(owner, owner, { role: 'user' }, 403);
  await change(owner, admin, { role: 'owner' }, 403);
  await request(owner, '/account', 'DELETE', { password, confirm: 'DELETE' }, 403);
  await assert.rejects(
    db('jarvis_users').where({ id: owner.userId }).update({ status: 'disabled' }),
    /Protected owner/,
  );
});

test('RBAC applies on every request and role changes, suspension and revocation invalidate existing sessions', async () => {
  for (const path of ['overview', 'users', 'topics', 'sources', 'ai', 'system', 'jobs', 'audit', 'usage']) {
    await request(member, '/admin/' + path, 'GET', undefined, 403);
    await request(owner, '/admin/' + path);
  }
  await change(owner, admin, { role: 'admin' });
  await request(admin, '/admin/overview', 'GET', undefined, 401);
  admin = await login('staff');
  await change(admin, member, { role: 'admin' }, 403);
  await change(admin, owner, { status: 'disabled' }, 403);
  await change(admin, admin, { ai_tokens: null }, 403);
  await change(admin, member, { status: 'disabled' });
  await request(member, '/auth/me', 'GET', undefined, 401);
  await change(admin, member, { status: 'active' });
  member = await login('member');
  await change(admin, member, { revoke: true });
  await request(member, '/auth/me', 'GET', undefined, 401);
  member = await login('member');
  assert.equal((await request(admin, '/admin/users?q=member')).length, 1);
});

test('system policy is owner-only, affects new schedules and gates registration and managed reservations', async () => {
  const { settings } = await request(owner, '/admin/system');
  const input = {
    ...settings,
    allowByok: true,
    briefingTime: '07:13',
    recommendations: 9,
    registration: false,
    retention: 15,
  };
  await request(admin, '/admin/system', 'PUT', input, 403);
  await request(owner, '/admin/system', 'PUT', input);
  await signup('closed', 403);
  await request(owner, '/admin/system', 'PUT', { ...input, registration: true });
  const fresh = await signup('fresh');
  assert.equal((await request(fresh, '/preferences')).notifications.briefingTime, '07:13');
  assert.equal(config.interests.target, 9);
  await change(admin, member, { ai_requests: 0 });
  await assert.rejects(complete(member), { code: 'AI_RATE_LIMITED' });
  await change(admin, member, { ai_requests: null, ai_tokens: 1 });
  await assert.rejects(complete(member), { code: 'AI_RATE_LIMITED' });
  await change(admin, member, { ai_tokens: null, ai_access: 'disabled' });
  assert.equal((await request(member, '/ai/config')).available, false);
  await assert.rejects(complete(member), { code: 'PROVIDER_UNAVAILABLE' });
});

test('provider keys are scoped, write-only and encrypted, routing selects managed or personal credentials and accounts for each', async (t) => {
  const key = secret(),
    personal = secret();
  const model = {
    id: 'test-structured',
    name: 'Structured',
    enabled: true,
    streaming: true,
    structuredOutput: true,
    maxInputTokens: 4096,
    maxOutputTokens: 512,
    timeoutMs: 3000,
    inputMicrosPerMillion: 1000,
    outputMicrosPerMillion: 2000,
  };
  const input = { name: 'OpenAI', enabled: true, key, models: [model] };
  const route = { provider: 'openai', model: model.id };
  const path = '/admin/ai/providers/openai';
  const edit = (purpose, value) => request(owner, '/admin/ai/routes/' + purpose, 'PUT', { route: value });
  const calls = [];
  t.mock.method(global, 'fetch', async (url, options) => {
    assert.equal(url, 'https://api.openai.com/v1/chat/completions');
    assert.equal(options.redirect, 'error');
    calls.push(options.headers.Authorization);
    return Response.json({
      choices: [{ message: { content: 'Private test response' } }],
      usage: { prompt_tokens: 12, completion_tokens: 3 },
    });
  });
  await request(admin, path, 'PUT', input, 403);
  await request(owner, path, 'PUT', input);
  await edit('default', route);
  await edit('daily_briefing', 'off');
  await assert.rejects(complete(owner), { code: 'PROVIDER_UNAVAILABLE' });
  await edit('daily_briefing', 'inherit');
  await request(owner, path, 'PUT', { ...input, enabled: false }, 409);
  await complete(owner);
  await change(owner, member, { ai_access: 'byok' });
  await assert.rejects(complete(member), { code: 'PROVIDER_UNAVAILABLE' });
  await request(member, '/account/credential', 'PUT', { provider: route.provider, key: personal });
  assert.equal((await request(member, '/ai/config')).available, true);
  await complete(member);
  assert.deepEqual(calls, ['Bearer ' + key, 'Bearer ' + personal]);
  const [today] = (await request(member, '/ai/usage')).windows;
  assert.ok(today.personalMicros > 0);
  assert.equal(today.limitMicros, today.remainingMicros);
  const usage = await request(owner, '/admin/usage');
  assert.deepEqual(usage.features.map((x) => x.access_mode).sort(), ['byok', 'managed']);
  for (const record of [
    await request(owner, '/admin/ai'),
    await request(member, '/ai/config'),
    await request(owner, '/admin/audit'),
    await db('jarvis_providers'),
    await db('jarvis_users').select('personal_key'),
    usage,
  ]) {
    assert.doesNotMatch(JSON.stringify(record), new RegExp([key, personal, 'Private test'].join('|')));
  }
  await request(member, '/account/credential', 'PUT', { remove: true });
  await assert.rejects(complete(member), { code: 'PROVIDER_UNAVAILABLE' });
  await edit('default', 'inherit');
});

test('shared catalog handles aliases, pause and discovery without duplicate coverage jobs', async () => {
  const body = { name: 'Marine Engineering', aliases: ['Ocean Engineering'], paused: false };
  const { id } = await request(admin, '/admin/topics', 'POST', body, 201);
  await request(admin, '/admin/topics', 'POST', { ...body, name: body.aliases[0], aliases: [] }, 409);
  await request(admin, '/admin/topics', 'POST', { ...body, id, paused: true }, 201);
  await request(admin, '/admin/topics/' + id + '/discover', 'POST', {}, 409);
  await request(admin, '/admin/topics', 'POST', { ...body, id }, 201);
  await request(admin, '/admin/topics/' + id + '/discover', 'POST', {}, 201);
  assert.equal((await db('jarvis_topic_jobs').where({ topic_id: id })).length, 1);
});

test('feed validation precedes registration and an approved source is shared across channels', async (t) => {
  const { SecureFeedHttp } = require('../dist/discovery/http');
  const transport = t.mock.method(SecureFeedHttp.prototype, 'fetch', async (url) => ({
    status: 200,
    url: new URL(url),
    body:
      '<rss version="2.0"><channel><title>Journal</title><description>News</description>' +
      '<link>https://journal.example/</link><item><title>Shared report</title><link>https://journal.example/one</link></item></channel></rss>',
  }));
  const [first, second] = await db('jarvis_topics').orderBy('name').limit(2).pluck('id');
  const post = (topicId, endpoint, status = 201) =>
    request(admin, '/admin/sources', 'POST', { topicId, endpoint, name: 'Journal' }, status);
  await post(first, 'http://localhost/feed', 409);
  assert.equal(transport.mock.callCount(), 0);
  const { id } = await post(first, 'https://journal.example/rss');
  assert.equal((await post(second, 'https://journal.example/rss')).id, id);
  assert.equal((await post(first, 'https://journal.example/rss')).id, id);
  assert.equal((await db('jarvis_topic_sources').where({ source_id: id })).length, 2);
  await request(admin, '/admin/sources/' + id, 'PATCH', { enabled: false });
  assert.equal((await request(admin, '/admin/sources?filter=disabled'))[0].id, id);
});

test('07:13 in Kathmandu becomes due at exactly 01:28 UTC and a change later that day cannot repeat it', async () => {
  const { ProactiveEngine } = require('../dist/proactive/engine');
  const user = await signup('minute');
  await request(user, '/profile', 'PATCH', { timezone: 'Asia/Kathmandu', timezoneAuto: false });
  await request(user, '/preferences', 'PATCH', {
    notifications: { briefing: true, briefingTime: '07:13', push: false },
  });
  await request(user, '/channels/onboarding/complete', 'POST');
  const due = new Date(Date.now() + 2 * 86400000);
  due.setUTCHours(1, 28, 0, 0);
  const run = (offset) =>
    app.get(ProactiveEngine).runOne('briefings', AbortSignal.timeout(5000), new Date(+due + offset), user.userId);
  assert.equal(await run(-60000), 'idle');
  assert.equal(
    +new Date((await db('jarvis_proactive_state').where({ user_id: user.userId }).first()).next_briefing_at),
    +due,
  );
  assert.equal(await run(0), 'ready');
  await request(user, '/preferences', 'PATCH', { notifications: { briefingTime: '07:14' } });
  assert.equal(await run(60000), 'idle');
  assert.equal((await db('jarvis_briefings').where({ user_id: user.userId, kind: 'daily' })).length, 1);
});

test('one-minute hosted schedules, concurrency fencing, paused jobs and recoverable worker errors', async () => {
  const sql = readFileSync('../../ops/supabase/cron.sql', 'utf8');
  assert.equal(sql.match(/cron\.schedule\('jarvis-v1-\w+', '\* \* \* \* \*'/g).length, 6);
  await request(admin, '/admin/jobs/proactive', 'PUT', { minutes: 5, enabled: true }, 400);
  const started = Promise.withResolvers(),
    release = Promise.withResolvers();
  const run = scheduled(db, config, 'proactive', async () => {
    started.resolve();
    await release.promise;
    return { outcomes: ['idle'] };
  });
  await started.promise;
  try {
    await request(admin, '/admin/jobs/proactive/run', 'POST', {}, 409);
    await scheduled(db, config, 'proactive', () => assert.fail('overlap'));
  } finally {
    release.resolve();
    await run;
  }
  await scheduled(db, config, 'proactive', () => assert.fail('duplicate'));
  await request(admin, '/admin/jobs/proactive', 'PUT', { minutes: 1, enabled: false });
  await request(admin, '/admin/jobs/proactive/run', 'POST', {}, 409);
  await assert.rejects(
    scheduled(db, config, 'cleanup', async () => {
      throw Error('private');
    }),
  );
  const failed = await db('jarvis_job_runs').where({ name: 'cleanup' }).first();
  assert.equal(failed.status, 'failed');
  assert.deepEqual(failed.details, {});
  await request(admin, '/admin/jobs/cleanup/run', 'POST', {});
});

test('deletion requires password and explicit confirmation, removes profile, sessions and preserves anonymous totals', async () => {
  await request(member, '/account', 'DELETE', { password }, 400);
  await request(member, '/account', 'DELETE', { password: secret(), confirm: 'DELETE' }, 403);
  await request(member, '/account', 'DELETE', { password, confirm: 'DELETE' }, 204);
  await request(member, '/auth/me', 'GET', undefined, 401);
  assert.equal(await db('jarvis_profiles').where({ user_id: member.userId }).first(), undefined);
  assert.equal((await db('jarvis_token_usage').where({ access_mode: 'byok' }).first()).user_id, null);
  assert.equal((await request(owner, '/admin/audit?q=account.deleted')).length, 1);
});
