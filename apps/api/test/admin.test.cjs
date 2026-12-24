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
const config = readConfig({
  JARVIS_AI_REQUESTS_PER_MINUTE: '30',
  JARVIS_JWT_SECRET: secret(),
  JARVIS_CREDENTIAL_KEY: secret(),
  JARVIS_AI_MODE: 'mock',
});
const password = secret();
let root, db, app, origin, owner, admin, member;
const localFetch = fetch;
async function request(account, path, method = 'GET', body, status = 200) {
  const res = await localFetch(origin + path, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(account && { Authorization: 'Bearer ' + account.accessToken }),
    },
    body: JSON.stringify(body),
  });
  assert.equal(res.status, status, method + ' ' + path);
  return status === 204 ? null : res.json();
}
const signup = (name, status = 201) =>
  request(null, '/auth/register', 'POST', { displayName: name, email: name + '@example.test', password }, status);
const login = (name) => request(null, '/auth/login', 'POST', { email: name + '@example.test', password });
const change = (actor, target, body, status) =>
  request(actor, '/admin/users/' + target.userId, 'PATCH', body, status);
const complete = (user) =>
  app.get(BrainService).complete(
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
  for (const path of [
    'overview',
    'users',
    'topics',
    'sources',
    'ai',
    'system',
    'jobs',
    'audit',
    'usage',
    'integrations',
  ]) {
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
  const refused = (await request(owner, '/admin/audit?q=user.updated')).find(
    (row) => row.actor_id === admin.userId && row.target === owner.userId,
  );
  assert.deepEqual(refused.detail, { result: 'denied' });
  await change(owner, admin, { role: 'user' });
  await request(admin, '/admin/overview', 'GET', undefined, 401);
  admin = await login('staff');
  await request(admin, '/admin/overview', 'GET', undefined, 403);
  await change(owner, admin, { role: 'admin' });
  admin = await login('staff');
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

test('V2 manual requests coalesce, survive the request and never count as an automatic heartbeat', async () => {
  const enqueue = () => request(admin, '/admin/jobs/radar/run', 'POST', {});
  const [one, two] = await Promise.all([enqueue(), enqueue()]);
  assert.equal(one.id, two.id);
  const job = async () => (await request(owner, '/admin/jobs')).schedules.find((row) => row.name === 'radar');
  assert.ok((await job()).requested_at);
  assert.equal((await job()).success_at, null);
  await scheduled(db, config, 'radar', async (manual) => {
    assert.equal(manual, true);
    return { outcomes: ['idle'] };
  });
  const result = await job();
  assert.equal(result.requested_at, null);
  assert.equal(result.last.actor_id, admin.userId);
  assert.equal(result.success_at, null);
  assert.equal(result.heartbeat_at, null);
  await scheduled(db, config, 'radar', async () => ({ outcomes: ['idle'] }));
  assert.ok((await job()).success_at);
  assert.ok((await job()).heartbeat_at);
  assert.equal((await job()).samples.length, 1);
  await db('jarvis_job_runs').insert(
    [1, 2, 3].map((remaining, index) => ({
      id: randomUUID(),
      name: 'radar',
      status: 'completed',
      started_at: new Date(Date.now() + 1000 * (index + 1)),
      details: { remaining },
      finished_at: new Date(Date.now() + 1000 * (index + 1)),
    })),
  );
  assert.equal((await job()).growing, true);
});

test('V2 preview fences concurrent catalog merges and preserves follows, aliases, sources and stable bookmarks', async () => {
  const create = async (name, aliases = []) =>
    (await request(admin, '/admin/topics', 'POST', { name, aliases, paused: false }, 201)).id;
  const from = await create('Woodland Photography', ['Forest cameras']);
  const into = await create('Forest Photography');
  const merge = (data, status = 201) => request(admin, '/admin/topics/merge', 'POST', data, status);
  await merge({ from, into: from }, 409);
  const old = await merge({ from, into });
  for (const topicId of [from, into]) await request(owner, '/channels', 'POST', { topicId }, 200);
  await request(admin, '/channels', 'POST', { topicId: from }, 200);
  await merge({ from, into, digest: old.digest }, 409);
  const source = await db('jarvis_sources').first();
  await db('jarvis_sources').where({ id: source.id }).update({ status: 'active' });
  await db('jarvis_topic_sources').insert(
    [from, into].map((topic_id) => ({
      topic_id,
      source_id: source.id,
      score: 100,
      facets: [],
      evidence: ['operator'],
      origin: 'operator',
      validated_at: new Date(),
    })),
  );
  const [article] = await db('jarvis_articles')
    .insert({
      source_id: source.id,
      canonical_url: 'https://journal.example/forest',
      title: 'Woodland Photography',
      topics: ['woodland photography'],
      attribution_ids: [source.id],
      identity_keys: [secret()],
      published_at: new Date(),
      fetched_at: new Date(),
    })
    .returning('id');
  await request(owner, '/radar/feedback/' + article.id, 'PATCH', { bookmarked: true });
  const preview = await merge({ from, into });
  assert.equal(preview.duplicates, 1);
  assert.equal(preview.sources, 1);
  const pair = { from, into, digest: preview.digest };
  await merge(pair);
  await merge(pair, 409);
  assert.equal((await db('jarvis_topic_sources').where({ topic_id: into })).length, 1);
  assert.equal((await db('jarvis_watchlists').where({ topic_id: into, enabled: true })).length, 2);
  assert.equal(
    (await db('jarvis_topic_aliases').where({ normalized_alias: 'forest cameras' }).first()).topic_id,
    into,
  );
  assert.equal((await request(owner, '/radar/saved')).items[0].id, article.id);
  assert.equal((await request(admin, '/admin/topics?q=woodland'))[0].id, into);
});

test('V2 delegated Lapse OAuth binds PKCE, owner and one-use state, isolates grants and honors global disable', async () => {
  const { LapseOAuth } = require('../dist/plugins/oauth');
  const { PluginService } = require('../dist/plugins/service');
  const { action } = require('../dist/plugins/contracts');
  const { createHash } = require('node:crypto');
  const settings = readConfig({
    JARVIS_JWT_SECRET: secret(),
    JARVIS_PLUGIN_KEY: secret(),
    JARVIS_LAPSE_MODE: 'live',
    JARVIS_LAPSE_ORIGIN: 'https://lapse.example',
    JARVIS_LAPSE_REDIRECT_URI: 'https://jarvis.example/plugins/lapse/callback',
    JARVIS_LAPSE_CLIENT_ID: 'fixture',
    JARVIS_LAPSE_CLIENT_SECRET: secret(),
  });
  let calls = 0,
    challenge,
    revoked = false,
    expired = false;
  const access = secret(),
    refresh = secret(),
    rotated = secret();
  let rotations = 0,
    temporaryFailure = true;
  const adapter = new LapseOAuth(
    settings.plugins.oauth,
    settings.plugins.key,
    async (issuer, path, _signal, bearer, body, basic) => {
      if (body) {
        assert.equal(
          Buffer.from(basic, 'base64').toString(),
          settings.plugins.oauth.client + ':' + settings.plugins.oauth.secret,
        );
        assert.equal(body.has('client_secret'), false);
      }
      calls++;
      assert.equal(issuer, 'https://lapse.example');
      if (path === '/oauth/token') {
        const rotate = body.get('grant_type') === 'refresh_token';
        if (rotate) {
          rotations++;
          assert.equal(body.get('refresh_token'), refresh);
        } else {
          assert.equal(createHash('sha256').update(body.get('code_verifier')).digest('base64url'), challenge);
        }
        return {
          status: 200,
          data: {
            access_token: access,
            refresh_token: rotate ? rotated : refresh,
            expires_in: rotate || rotations ? 600 : 1,
            token_type: 'Bearer',
            scope: 'items:read',
          },
        };
      }
      if (path === '/oauth/revoke') {
        assert.equal(body.get('token'), rotated);
        revoked = true;
        return { status: 200 };
      }
      assert.equal(bearer, access);
      if (path === '/integrations/v1/identity')
        return {
          status: 200,
          data: { subject: 'private-subject', issuer },
        };
      if (expired) return { status: 401 };
      if (temporaryFailure) {
        temporaryFailure = false;
        return { status: 503 };
      }
      const url = new URL(issuer + path);
      assert.equal(url.searchParams.get('kind'), 'EXPIRATION');
      if (url.pathname === '/integrations/v1/categories')
        return { status: 200, data: { items: [{ id: 82, name: 'Subscriptions' }], nextCursor: null } };
      if (url.searchParams.has('from')) assert.equal(url.searchParams.get('categoryId'), '82');
      return {
        status: 200,
        data: {
          items: [
            {
              id: randomUUID(),
              version: 'a'.repeat(64),
              itemKind: 'EXPIRATION',
              name: 'Subscription',
              category: null,
              expiryType: 'RECURRING',
              effectiveExpiryDate: '2027-01-01',
              renewalMode: 'MANUAL',
              canRenew: true,
              notes: 'private',
            },
          ],
          nextCursor: null,
        },
      };
    },
  );
  const service = new PluginService(db, settings, adapter);
  const link = async () => {
    const url = new URL((await service.connect(owner.userId, 'lapse')).authorizationUrl);
    assert.equal(url.searchParams.get('scope'), 'items:read');
    challenge = url.searchParams.get('code_challenge');
    return url.searchParams.get('state');
  };
  const mismatch = await link();
  assert.equal(await service.callback(mismatch, 'code', 'https://wrong.example'), false);
  assert.equal(await service.callback(mismatch, 'code', settings.plugins.oauth.origin), false);
  const denied = await link();
  assert.equal(await service.callback(denied), false);
  assert.equal(await service.callback(denied, 'code'), false);
  assert.equal(calls, 0);
  const cancelled = await link();
  await service.disconnect(owner.userId, 'lapse');
  assert.equal(await service.callback(cancelled, 'code'), false);
  assert.equal(calls, 0);
  const state = await link();
  const results = await Promise.all([
    service.callback(state, 'code', settings.plugins.oauth.origin),
    service.callback(state, 'code', settings.plugins.oauth.origin),
  ]);
  assert.deepEqual(results.sort(), [false, true]);
  assert.equal(await service.callback(state, 'code', settings.plugins.oauth.origin), false);
  assert.equal(await service.canRead(admin.userId), false);
  assert.ok(await service.canRead(owner.userId));
  assert.equal(
    (await service.detail(owner.userId, 'lapse')).permissions.find((x) => x.scope === 'briefing:read').granted,
    false,
  );
  await service.changeScope(owner.userId, 'lapse', 'briefing:read', true);
  const read = () =>
    service.run(
      owner.userId,
      randomUUID(),
      action('lapse.items.list', {}),
      { origin: 'manual' },
      AbortSignal.timeout(3000),
    );
  assert.equal((await read()).state, 'failed');
  assert.equal((await read()).state, 'succeeded');
  const parse = require('../dist/plugins/routing').parseTool;
  const targeted = await service.run(
    owner.userId,
    randomUUID(),
    parse('Which subscriptions renew this month?', '2027-01-01', true),
    { origin: 'manual' },
    AbortSignal.timeout(3000),
  );
  assert.equal(targeted.state, 'succeeded');
  assert.equal(targeted.result.items[0].renewalMode, 'MANUAL');
  assert.ok(!JSON.stringify(targeted).includes('private'));
  assert.equal(rotations, 1);
  const toggle = (who, enabled, status) => request(who, '/admin/integrations/lapse', 'PUT', { enabled }, status);
  await toggle(admin, false, 403);
  await toggle(owner, false);
  assert.equal((await service.detail(owner.userId, 'lapse')).unavailableReason, 'disabled');
  const before = calls;
  await assert.rejects(read());
  assert.equal(calls, before);
  const views = JSON.stringify([
    await request(admin, '/admin/integrations'),
    await request(admin, '/admin/audit'),
    await service.detail(owner.userId, 'lapse'),
    await db('jarvis_plugin_connections').where({ user_id: owner.userId }),
  ]);
  for (const text of [access, refresh, rotated, 'private-subject']) assert.ok(!views.includes(text));
  await toggle(owner, true);
  await service.disconnect(owner.userId, 'lapse');
  assert.ok(revoked);
  assert.equal(
    (await db('jarvis_plugin_connections').where({ user_id: owner.userId }).first()).credential_ciphertext,
    null,
  );
  assert.ok(await service.callback(await link(), 'code', settings.plugins.oauth.origin));
  expired = true;
  assert.equal((await read()).state, 'failed');
  assert.equal(await service.canRead(owner.userId), false);
});

test('V2 actual scheduler timer dispatches 07:13 in Jakarta and New York with controlled dates, no manual request', async (t) => {
  const { ProactiveScheduler } = require('../dist/proactive/scheduler');
  const { localInstant } = require('../dist/proactive/time');
  const { setTimeout: sleep } = require('node:timers/promises');
  const zones = ['Asia/Jakarta', 'America/New_York'];
  const day = new Date(Date.now() + 5 * 86400000).toISOString().slice(0, 10);
  const users = [];
  for (const [index, zone] of zones.entries()) {
    const user = await signup('timer' + index);
    users.push(user.userId);
    const topic = await db('jarvis_topics').first('id');
    await request(user, '/channels/onboarding/complete', 'POST', {
      occupation: 'SWE',
      occupationStatus: 'working',
      briefing: true,
      briefingTime: '07:13',
      timezone: zone,
      timezoneAuto: false,
      push: false,
      selections: [{ topicId: topic.id }],
    });
    assert.equal((await request(user, '/profile')).backgroundName, 'Software Engineer');
  }
  const due = zones.map((zone) => localInstant(day, '07:13', zone));
  const scheduler = app.get(ProactiveScheduler);
  await db('jarvis_job_schedules').where({ name: 'proactive' }).update({ enabled: true, next_at: new Date() });
  config.proactive.enabled = true;
  config.proactive.tickMs = 1000;
  config.proactive.batch = 12;
  t.mock.timers.enable({ apis: ['Date'], now: +due[0] - 60000 });
  scheduler.onModuleInit();
  const wait = async (test) => {
    for (let i = 0; i < 80; i++) {
      if (await test()) return;
      await sleep(100);
    }
    assert.fail('timer did not dispatch');
  };
  try {
    const automatic = () => db('jarvis_job_runs').where({ name: 'proactive', actor_id: null, status: 'completed' });
    const ready = () =>
      db('jarvis_briefings').whereIn('user_id', users).where({ kind: 'daily', status: 'ready', local_date: day });
    await wait(() => automatic().where('finished_at', new Date()).first());
    assert.equal((await ready()).length, 0);
    for (const [i, date] of due.entries()) {
      t.mock.timers.setTime(+date);
      await wait(() => automatic().where('finished_at', date).first());
      const rows = await ready();
      assert.equal(rows.length, i + 1);
      assert.equal(+rows.find((r) => r.user_id === users[i]).generated_at, +date);
    }
    assert.equal((await db('jarvis_notification_history').whereIn('user_id', users)).length, 0);
  } finally {
    await scheduler.onModuleDestroy();
    config.proactive.enabled = false;
    t.mock.timers.reset();
  }
});

test('consumer provider discovery, test inference, safe fallback, ledger and retirement', async (t) => {
  const model = {
    id: 'vendor/test-id',
    name: 'Test model',
    enabled: true,
    streaming: false,
    structuredOutput: true,
    maxInputTokens: 4096,
    maxOutputTokens: 512,
    timeoutMs: 3000,
    inputMicrosPerMillion: 1000,
    outputMicrosPerMillion: 2000,
  };
  const path = '/admin/ai/providers/custom-team';
  const key = secret();
  const settings = {
    name: 'Team',
    enabled: true,
    key,
    models: [model],
    options: { baseUrl: 'https://ai.example/v1', project: 'project', retries: 0 },
  };
  for (const baseUrl of [
    'https://localhost/ai',
    'https://10.0.0.1/v1',
    'http://ai.example',
    'https://ai.example/v1?token=secret',
    'https://user:pass@ai.example',
  ]) {
    await request(owner, path, 'PUT', { ...settings, options: { baseUrl } }, 400);
  }
  await request(admin, path, 'PUT', settings, 403);
  await request(owner, path, 'PUT', settings);
  await request(
    owner,
    path,
    'PUT',
    { ...settings, key: undefined, options: { baseUrl: 'https://different.example/v1' } },
    409,
  );
  assert.doesNotMatch(JSON.stringify(await request(owner, '/admin/ai')), new RegExp(key));
  const calls = [];
  let fault = 0;
  const answer = 'Sensitive reply';
  const transport = async (url, init) => {
    assert.ok(url.startsWith('https://ai.example/v1/'));
    assert.equal(init.headers.Authorization, 'Bearer ' + key);
    assert.equal(init.headers['OpenAI-Project'], 'project');
    assert.equal(init.redirect, 'error');
    if (url.endsWith('/models')) return Response.json({ data: [{ id: model.id }, { id: key }] });
    calls.push(JSON.parse(init.body));
    if (fault) return Response.json({ error: { message: key } }, { status: fault });
    return Response.json({
      choices: [{ message: { content: answer } }],
      usage: { prompt_tokens: 8, completion_tokens: 3 },
    });
  };
  t.mock.method(require('../dist/discovery/http').outbound, 'providerRequest', transport);
  const backup = t.mock.method(global, 'fetch', async () =>
    Response.json({ choices: [{ message: { content: 'Second model' } }] }),
  );
  const catalog = await request(owner, path + '/test', 'POST', {});
  assert.deepEqual(catalog.ids, [model.id]);
  const probe = { model: model.id, prompt: 'Sensitive prompt' };
  await request(admin, path + '/prompt', 'POST', probe, 403);
  const result = await request(owner, path + '/prompt', 'POST', probe);
  assert.equal(result.text, answer);
  assert.equal(result.usage.inputTokens, 8);
  assert.ok(result.latency >= 0);
  const assistant = '/admin/ai/routes/assistant_chat';
  const previous = (await request(owner, '/admin/ai')).routes.assistant_chat;
  await request(owner, assistant, 'PUT', { route: { provider: 'custom-team', model: model.id } });
  const send = await app
    .get(BrainService)
    .chat(owner.userId, randomUUID(), [{ role: 'user', content: 'Hi' }], AbortSignal.timeout(3000));
  const parts = [];
  await send.execute(async (text) => parts.push(text));
  assert.deepEqual(parts, [answer]);
  assert.ok(!calls.at(-1).stream);
  await request(owner, assistant, 'PUT', { route: previous ?? 'inherit' });
  const route = {
    provider: 'custom-team',
    model: model.id,
    temperature: 0.4,
    maxOutputTokens: 128,
    fallback: { provider: 'openai', model: 'test-structured' },
  };
  const edit = (value) => request(owner, '/admin/ai/routes/daily_briefing', 'PUT', { route: value });
  await edit(route);
  await request(owner, path, 'DELETE', {}, 409);
  fault = 429;
  const fallback = await complete(owner);
  assert.equal(fallback.text, 'Second model');
  assert.equal(fallback.model.provider, 'openai');
  assert.equal(calls.at(-1).temperature, 0.4);
  assert.equal(calls.at(-1).max_tokens, 128);
  fault = 503;
  await assert.rejects(complete(owner), { code: 'PROVIDER_UNAVAILABLE' });
  assert.equal(backup.mock.callCount(), 1);
  const logs = await request(owner, '/admin/ai/logs');
  assert.ok(logs.some((x) => x.purpose === 'provider_probe' && x.output_tokens === 3 && x.latency !== null));
  assert.ok(logs.some((x) => x.error_code === 'PROVIDER_BUSY'));
  assert.doesNotMatch(JSON.stringify([logs, await request(owner, '/admin/audit')]), new RegExp(key + '|Sensitive'));
  await edit('inherit');
  await request(owner, path, 'DELETE', {});
  assert.equal((await db('jarvis_providers').where({ key: 'custom-team' }).first()).credential, null);
  assert.ok((await request(owner, '/admin/ai/logs')).some((row) => row.provider_key === 'custom-team'));
});

test('public JSON Feed preserves attribution and dates, rejects invalid items and schedules once', async (t) => {
  const { parseFeed } = require('../dist/discovery/connectors');
  const data = {
    version: 'https://jsonfeed.org/version/1.1',
    title: 'Independent feed',
    items: [
      {
        id: '1',
        url: 'https://journal.example/json/story',
        title: 'Research',
        content_text: 'Abstract',
        date_published: '2026-04-02T22:41:00Z',
        image: 'https://journal.example/thumb.png',
      },
      { id: '2', url: 'javascript:alert(1)', title: 'Invalid' },
      { id: '3', url: 'https://journal.example/no-date', title: 'Another story' },
    ],
  };
  const url = new URL('https://journal.example/json');
  const body = JSON.stringify(data);
  const parsed = parseFeed(body, url, false);
  assert.equal(parsed.kind, 'jsonfeed');
  assert.equal(parsed.items.length, 2);
  assert.equal(parsed.items[0].publishedAt.toISOString(), '2026-04-02T22:41:00.000Z');
  assert.equal(parsed.items[1].publishedAt, null);
  assert.equal(parsed.items[0].content, null);
  assert.equal(parsed.items[0].image.url, data.items[0].image);
  const { SecureFeedHttp } = require('../dist/discovery/http');
  t.mock.method(SecureFeedHttp.prototype, 'fetch', async () => ({ url, status: 200, body }));
  const { id: topicId } = await db('jarvis_topics').first('id');
  const { id } = await request(
    admin,
    '/admin/sources',
    'POST',
    { connector: 'jsonfeed', endpoint: url.href, topicId, intervalSeconds: 900 },
    201,
  );
  const schedule = '/admin/sources/' + id + '/schedule';
  await request(admin, schedule, 'PATCH', { intervalSeconds: 600 });
  await db('jarvis_sources')
    .where({ id })
    .update({ next_poll_at: new Date(Date.now() + 1000000) });
  const sync = () => request(admin, schedule, 'PATCH', { sync: true });
  await sync();
  const source = await db('jarvis_sources').where({ id }).first();
  assert.equal(source.poll_interval_seconds, 600);
  assert.ok(+source.next_poll_at <= Date.now());
  await sync();
  assert.equal(+(await db('jarvis_sources').where({ id }).first()).next_poll_at, +source.next_poll_at);
});

test('memory pause hides recall and bulk clear is owner scoped, password rotation revokes all sessions', async () => {
  const user = await signup('memorychecks');
  const data = { content: 'I like mountain climbing', kind: 'preference' };
  const other = await request(owner, '/memories', 'POST', data, 201);
  await request(user, '/memories', 'POST', data, 201);
  const context = app.get(require('../dist/assistant/context').ContextService);
  const recall = () => context.retrieve(user.userId, 'mountain climbing');
  assert.ok((await recall()).some((x) => x.source === 'memory'));
  await request(user, '/preferences', 'PATCH', { privacy: { personalMemory: false } });
  assert.equal((await recall()).length, 0);
  await request(user, '/memories', 'DELETE', {}, 400);
  await request(user, '/memories', 'DELETE', { confirm: 'CLEAR' }, 204);
  assert.equal((await request(user, '/memories')).items.length, 0);
  assert.equal((await request(owner, '/memories/' + other.id)).content, data.content);
  const second = await login('memorychecks');
  const replacement = secret();
  await request(user, '/account/password', 'PUT', { current: secret(), password: replacement }, 403);
  await request(user, '/account/password', 'PUT', { current: password, password: replacement }, 204);
  await request(second, '/auth/me', 'GET', undefined, 401);
  await request(null, '/auth/login', 'POST', { email: 'memorychecks@example.test', password: replacement });
});

test('owner can set Lapse issuer and rotate encrypted client credentials without publishing a connection', async () => {
  config.plugins.key = randomBytes(32);
  const spec = {
    origin: 'https://auth.example',
    client: 'jarvis',
    redirect: 'https://api.example/plugins/lapse/callback',
    secret: randomBytes(32).toString('base64url'),
  };
  const url = '/admin/integrations/lapse/config';
  await request(admin, url, 'PUT', spec, 403);
  await request(owner, url, 'PUT', { ...spec, origin: 'https://127.0.0.1' }, 409);
  await request(owner, url, 'PUT', spec);
  const state = await request(owner, '/admin/integrations');
  assert.equal(state.configured, true);
  assert.equal(state.origin, spec.origin);
  assert.equal((await request(owner, '/plugins/lapse')).connected, false);
  assert.doesNotMatch(
    JSON.stringify([state, await db('jarvis_system'), await db('jarvis_admin_audit')]),
    new RegExp(spec.secret),
  );
});

test('reader restricts classification to source topics and summaries to publisher sentences', async (t) => {
  const article = await db('jarvis_articles').where({ canonical_url: 'https://journal.example/forest' }).first();
  const path = '/discovery/articles/' + article.id;
  const excerpt = 'One green tree. An interview on photography.';
  await db('jarvis_articles').where({ id: article.id }).update({ excerpt });
  const brain = app.get(BrainService);
  t.mock.method(brain, 'complete', async ({ purpose, structured, messages }) => {
    const args = JSON.parse(messages[1].content);
    if (purpose === 'article_summary') {
      assert.deepEqual(args, ['One green tree.', 'An interview on photography.']);
      assert.ok(!structured.validate({ sentences: [9] }));
      return { structured: { sentences: [1, 1] } };
    }
    assert.equal(purpose, 'article_classification');
    assert.ok(!structured.validate({ topics: [-1] }));
    assert.ok(!structured.validate({ topics: [args.topics.length] }));
    return { structured: { topics: [0] } };
  });
  assert.equal((await request(owner, path + '/summary', 'POST', {})).summary, 'An interview on photography.');
  const result = await request(owner, path + '/classify', 'POST', {});
  assert.equal(result.topics.length, 1);
  assert.ok(await db('jarvis_topics').where({ name: result.topics[0], paused: false }).first());
});

test('production rejects all isolated integration switches', () => {
  for (const key of ['JARVIS_LAPSE_MODE', 'JARVIS_WEB_SEARCH_MODE', 'JARVIS_PUSH_MODE', 'JARVIS_AI_MODE']) {
    assert.throws(() => readConfig({ NODE_ENV: 'production', JARVIS_JWT_SECRET: secret(), [key]: 'mock' }));
  }
});

test('InferHub adaptive bids can use default limits, with one reservation and settlement per prompt', async (t) => {
  const path = '/admin/ai/providers/inferhub';
  const model = {
    id: 'local/test',
    name: 'Local',
    structuredOutput: true,
    enabled: true,
    streaming: true,
    maxInputTokens: 2000,
    maxOutputTokens: 500,
    timeoutMs: 3000,
    adaptiveBidding: true,
  };
  const input = { name: 'InferHub', enabled: true, key: secret(), models: [model] };
  await request(owner, '/admin/ai/providers/google', 'PUT', input, 409);
  for (const invalid of [
    { adaptiveBidding: false },
    { inputMicrosPerMillion: 10 },
    { inputMicrosPerMillion: 0, outputMicrosPerMillion: 10 },
  ]) {
    await request(owner, path, 'PUT', { ...input, models: [{ ...model, ...invalid }] }, 400);
  }
  await request(owner, path, 'PUT', input);
  const catalog = await request(owner, '/admin/ai');
  const saved = catalog.providers.find((p) => p.key === 'inferhub').models[0];
  assert.equal(saved.adaptiveBidding, true);
  assert.equal(saved.inputMicrosPerMillion, catalog.inferhubBidDefaults.inputMicrosPerMillion);
  assert.equal(saved.outputMicrosPerMillion, catalog.inferhubBidDefaults.outputMicrosPerMillion);

  const calls = [];
  const records = () =>
    db('jarvis_token_usage').where({ provider_key: 'inferhub', model_id: model.id }).orderBy('created_at');
  t.mock.method(global, 'fetch', async (url, init) => {
    calls.push(init.headers['x-max-input-price']);
    const current = (await records()).at(-1);
    assert.equal(current.status, 'reserved');
    assert.equal(Number(current.reserved_micros), 800);
    if (calls.length === 1 || calls.length > 3)
      return Response.json({ error: { code: 'no_provider_under_bid' } }, { status: 402 });
    assert.equal(JSON.parse(init.body).stream, true);
    const usage = { prompt_tokens: 1000, completion_tokens: 100, ...(calls.length === 3 && { cost: '0.000013' }) };
    return new Response('data: ' + JSON.stringify({ choices: [{ delta: { content: 'OK' } }], usage }) + '\n\ndata: [DONE]\n\n', {
      headers: { 'content-type': 'text/event-stream' },
    });
  });
  const probe = (status = 200) =>
    request(owner, path + '/prompt', 'POST', { model: model.id, prompt: 'Test' }, status);
  const estimated = await probe();
  assert.deepEqual(calls, ['0.010000', '0.050000']);
  assert.equal(estimated.usage.costKind, 'estimated');
  assert.equal(estimated.usage.chargedMicros, 70);
  const confirmed = await probe();
  assert.equal(confirmed.usage.costKind, 'confirmed');
  assert.equal(confirmed.usage.chargedMicros, 13);
  const rejected = await probe(409);
  assert.match(rejected.error.message, /price limit/);
  assert.equal(calls.length, 7);
  assert.deepEqual(
    (await records()).map((row) => [row.cost_kind, Number(row.charged_micros)]),
    [
      ['estimated', 70],
      ['confirmed', 13],
      ['none', 0],
    ],
  );
});

test('InferHub bid exhaustion cannot trigger a fallback and policy edits stop additional offers', async (t) => {
  const route = {
    provider: 'inferhub',
    model: 'local/test',
    fallback: { provider: 'openai', model: 'test-structured' },
  };
  const path = '/admin/ai/routes/daily_briefing';
  await request(owner, path, 'PUT', { route });
  const calls = [];
  let revoke = false;
  t.mock.method(global, 'fetch', async (url, options) => {
    calls.push(JSON.parse(options.body).model);
    if (revoke) await request(owner, path, 'PUT', { route: 'off' });
    return Response.json({ error: { code: 'no_provider_under_bid' } }, { status: 402 });
  });
  await assert.rejects(complete(owner), { code: 'PROVIDER_BID_LIMIT', unbilled: true });
  assert.deepEqual(calls, Array(4).fill(route.model));
  revoke = true;
  calls.length = 0;
  await assert.rejects(complete(owner), { code: 'AI_CANCELLED', unbilled: true });
  assert.deepEqual(calls, [route.model]);
  await request(owner, path, 'PUT', { route: 'inherit' });
});

test('managed chat fails over once on exhausted capacity and never replays an accepted stream', async (t) => {
  const path = '/admin/ai/routes/assistant_chat';
  const route = {
    provider: 'inferhub',
    model: 'local/test',
    fallback: { provider: 'openai', model: 'test-structured' },
  };
  const previous = (await request(owner, '/admin/ai')).routes.assistant_chat;
  await request(owner, path, 'PUT', { route });
  const calls = [];
  let inStream = false;
  const events = (body) => new Response(body, { headers: { 'content-type': 'text/event-stream' } });
  t.mock.method(global, 'fetch', async (_, init) => {
    const body = JSON.parse(init.body);
    assert.equal(body.stream, true);
    calls.push([body.model, init.headers['x-max-input-price']]);
    if (inStream) return events('data: {"error":{"code":"rate_limit"}}\n\n');
    if (body.model === route.model)
      return Response.json(
        { error: { error_class: 'capacity_saturated' } },
        { status: 429, headers: { 'retry-after': '0' } },
      );
    return events('data: {"choices":[{"delta":{"content":"OK"}}]}\n\ndata: [DONE]\n\n');
  });
  const send = async () => {
    const run = await app
      .get(BrainService)
      .chat(owner.userId, randomUUID(), [{ role: 'user', content: 'Hello' }], AbortSignal.timeout(5000));
    return run.execute();
  };
  assert.equal((await send()).text, 'OK');
  assert.deepEqual(calls, [
    [route.model, '0.010000'],
    [route.model, '0.010000'],
    [route.fallback.model, undefined],
  ]);
  inStream = true;
  calls.length = 0;
  await assert.rejects(send(), { code: 'PROVIDER_RATE_LIMITED', unbilled: false });
  assert.equal(calls.length, 1);
  const rows = (await request(owner, '/admin/ai/logs')).filter(
    (row) => row.model_id === route.model && row.purpose === 'assistant_chat',
  );
  assert.deepEqual(
    rows.map((r) => [r.error_code, r.cost_kind]),
    [
      ['PROVIDER_RATE_LIMITED', 'held'],
      ['PROVIDER_SATURATED', 'none'],
    ],
  );
  await request(owner, path, 'PUT', { route: previous ?? 'inherit' });
});

test('ordered routes inherit, reject invalid targets and trace only eligible unbilled attempts', async (t) => {
  const ai = '/admin/ai';
  const prior = await request(owner, ai);
  const path = ai + '/routes/';
  const edit = (purpose, route, status = 200) => request(owner, path + purpose, 'PUT', { route }, status);
  const provider = 'custom-chain';
  const targets = ['first', 'disabled', 'second', 'third', 'chat'].map((model) => ({ provider, model }));
  const [first, disabled, second, third, chat] = targets;
  const models = targets.map(({ model: id }) => ({
    id,
    name: id,
    enabled: true,
    streaming: true,
    structuredOutput: id !== 'chat',
    maxInputTokens: 4096,
    maxOutputTokens: 512,
    timeoutMs: 3000,
    inputMicrosPerMillion: 2000,
    outputMicrosPerMillion: 3000,
  }));
  const chain = {
    ...first,
    fallbacks: [{ ...disabled, enabled: false }, second, third],
    temperature: 0.25,
    timeoutMs: 2500,
    maxAttempts: 3,
    conditions: ['PROVIDER_SATURATED'],
  };
  await request(owner, ai + '/providers/' + provider, 'PUT', {
    name: 'Chain',
    enabled: true,
    key: secret(),
    models,
    options: { baseUrl: 'https://ai.example/v1', retries: 0 },
  });
  await request(admin, path + 'default', 'PUT', { route: chain }, 403);
  await request(await signup('trace-reader'), ai + '/requests', 'GET', undefined, 403);
  await edit('default', { ...first, fallbacks: [second, second] }, 409);
  await edit('default', { ...first, fallbacks: [chat] }, 409);
  await edit('default', { ...first, maxAttempts: 2 }, 409);
  await edit('default', { ...first, conditions: ['AI_TIMEOUT'] }, 400);
  await edit('default', { ...first, fallback: third });
  assert.deepEqual((await request(owner, ai)).routes.default.fallbacks, [third]);
  await edit('daily_briefing', second);
  await edit('default', chain);
  assert.equal((await request(owner, ai)).effective.daily_briefing.model, second.model);
  await edit('daily_briefing', 'inherit');
  assert.equal((await request(owner, ai)).effective.daily_briefing.model, first.model);
  const calls = [];
  let mode = 'success';
  const budget = config.ai.requestsPerMinute;
  config.ai.requestsPerMinute = 120;
  t.after(() => {
    config.ai.requestsPerMinute = budget;
  });
  t.mock.method(require('../dist/discovery/http').outbound, 'providerRequest', async (_, init) => {
    const { model, temperature } = JSON.parse(init.body);
    calls.push([model, temperature]);
    if (mode === 'unknown') throw Error('network');
    if (mode === 'billed')
      return Response.json({ error: { code: 'capacity_saturated' }, usage: { cost: 0.01 } }, { status: 429 });
    if (model !== 'third')
      return Response.json(
        { error: { code: mode === 'rate' ? 'rate_limit' : 'capacity_saturated' } },
        { status: 429 },
      );
    return Response.json({
      choices: [{ message: { content: 'Private output' } }],
      usage: { prompt_tokens: 4, completion_tokens: 2, cost: 0.0001 },
    });
  });
  const result = await complete(owner);
  assert.equal(result.model.id, 'third');
  assert.deepEqual(calls, [
    ['first', 0.25],
    ['second', 0.25],
    ['third', 0.25],
  ]);
  const logs = await request(owner, ai + '/requests?model=third');
  assert.deepEqual(
    logs.map((l) => [l.attempt, l.model_id, l.cost_kind]),
    [
      [1, 'first', 'none'],
      [2, 'second', 'none'],
      [3, 'third', 'confirmed'],
    ],
  );
  assert.equal(new Set(logs.map((l) => l.trace)).size, 1);
  assert.equal(logs[2].fallback_reason, 'PROVIDER_SATURATED');
  assert.equal(logs[2].exchanges[0].decision, 'accepted');
  assert.doesNotMatch(JSON.stringify(logs), /Private/);
  const costs = await request(owner, ai + '/costs?group=feature&provider=' + provider);
  assert.equal(Number(costs[0].requests), 1);
  assert.equal(Number(costs[0].attempts), 3);
  assert.equal(Number(costs[0].reported), 100);
  // An isolated test of the primary must not inherit global fallback models.
  calls.length = 0;
  await request(
    owner,
    ai + '/providers/' + provider + '/prompt',
    'POST',
    { model: first.model, prompt: 'Single test' },
    409,
  );
  assert.deepEqual(calls, [['first', undefined]]);
  for (const scenario of ['rate', 'billed', 'unknown']) {
    mode = scenario;
    calls.length = 0;
    await assert.rejects(complete(owner));
    assert.equal(calls.length, 1);
  }
  mode = 'success';
  calls.length = 0;
  await edit('daily_briefing', { ...chain, maxAttempts: 2 });
  await assert.rejects(complete(owner), { code: 'PROVIDER_SATURATED' });
  assert.deepEqual(
    calls.map((c) => c[0]),
    ['first', 'second'],
  );
  await edit('daily_briefing', prior.routes.daily_briefing ?? 'inherit');
  await edit('default', prior.routes.default ?? 'inherit');
  await request(owner, ai + '/providers/' + provider, 'DELETE', {});
});

test('InferHub preserves catalog IDs without a slash through configuration, routing and inference', async (t) => {
  const path = '/admin/ai/providers/inferhub';
  const id = 'gemini-3.8-flash';
  const legacy = 'ag/gemini-3.8-flash-high';
  const input = { name: 'InferHub', enabled: true, key: secret(), models: [] };
  const sent = [];
  t.mock.method(global, 'fetch', async (url, options) => {
    if (url === 'https://api.inferhub.dev/v1/models') return Response.json({ data: [{ id }, { id: legacy }] });
    assert.equal(url, 'https://api.inferhub.dev/v1/chat/completions');
    sent.push(JSON.parse(options.body).model);
    return Response.json({
      choices: [{ message: { content: 'OK' } }],
      usage: { prompt_tokens: 9, completion_tokens: 1 },
    });
  });
  await request(owner, path, 'PUT', input);
  const { ids } = await request(owner, path + '/test', 'POST', {});
  assert.deepEqual(ids, [id, legacy]);
  const models = ids.map((model) => ({
    id: model,
    name: model,
    enabled: true,
    streaming: false,
    adaptiveBidding: true,
    maxInputTokens: 8192,
    maxOutputTokens: 1024,
    timeoutMs: 15000,
  }));
  const save = (models, status = 200) =>
    request(owner, path, 'PUT', { name: input.name, enabled: true, models }, status);
  await save(models);
  const saved = (await request(owner, '/admin/ai')).providers.find((p) => p.key === 'inferhub');
  assert.deepEqual(
    saved.models
      .filter((m) => m.enabled)
      .map((m) => m.id)
      .sort(),
    [legacy, id],
  );
  assert.equal(saved.prices[id], undefined);
  assert.match((await save([models[0], models[0]], 409)).error.message, /duplicate/i);
  await save([{ ...models[0], id: 'https://invalid.example' }], 400);
  await save([{ ...models[0], id: 'mock/invalid' }], 400);
  const route = '/admin/ai/routes/assistant_chat';
  const previous = (await request(owner, '/admin/ai')).routes.assistant_chat;
  await request(owner, route, 'PUT', { route: { provider: 'inferhub', model: id } });
  assert.deepEqual(sent, []);
  // Exercise the saved Assistant route with an independent user's request budget.
  const user = await signup('inferhub-reader');
  const run = await app
    .get(BrainService)
    .chat(user.userId, randomUUID(), [{ role: 'user', content: 'Test' }], AbortSignal.timeout(5000));
  assert.equal((await run.execute()).text, 'OK');
  assert.deepEqual(sent, [id]);
  await request(owner, route, 'PUT', { route: previous ?? 'inherit' });
});

test('migration 18 upgrades old fallback JSON without resetting defaults or disabled features', async () => {
  const migration = require('../migrations/202612240018_ai_routing.cjs');
  const first = { provider: 'openai', model: 'one' };
  const second = { provider: 'inferhub', model: 'two' };
  const routes = {
    default: { ...first, fallback: second, temperature: 0 },
    daily_briefing: 'off',
    assistant_chat: second,
  };
  await db.transaction(async (tx) => {
    await tx.raw('create temporary table jarvis_system (routes jsonb,version integer) on commit drop');
    await tx.raw('create temporary table jarvis_providers (key text) on commit drop');
    await tx.raw(
      'create temporary table jarvis_token_usage (provider_key text,model_id text,created_at timestamptz,purpose text,simulated boolean) on commit drop',
    );
    await tx.raw('set local search_path to pg_temp');
    await tx('jarvis_system').insert({ routes, version: 4 });
    await migration.up(tx);
    const state = await tx('jarvis_system').first();
    assert.deepEqual(state.routes, { ...routes, default: { ...first, temperature: 0, fallbacks: [second] } });
    assert.equal(state.version, 5);
  });
});

test('AI Engine reads a migration 17 installation and unlocks writes after migration 18', async () => {
  const legacy = schema + '_legacy';
  await root.raw('create schema ??', [legacy]);
  const store = knex({ ...local, searchPath: [legacy], migrations: { ...local.migrations, schemaName: legacy } });
  let server;
  const original = origin;
  try {
    for (let n = 0; n < 17; n++) await store.migrate.up();
    assert.equal(await store.migrate.currentVersion(), '202612230017');
    server = await createApp(store, readConfig({ JARVIS_JWT_SECRET: secret() }), true);
    await server.listen(0, '127.0.0.1');
    origin = await server.getUrl();
    const user = await signup('legacy');
    await provisionOwner(store, user.userId, 'legacy@example.test', password);
    const session = await login('legacy');
    const provider = { key: 'inferhub', name: 'Existing provider', enabled: true, managed: true };
    await store('jarvis_providers').insert(provider);
    const target = { provider_key: provider.key, model_id: 'existing/chat' };
    await store('jarvis_models').insert({
      ...target,
      name: 'Existing model',
      enabled: true,
      capabilities: { streaming: true },
      max_input_tokens: 4096,
      max_output_tokens: 512,
      timeout_ms: 3000,
      input_price_micros_per_million: 1000,
      output_price_micros_per_million: 2000,
    });
    const requestId = randomUUID();
    await store('jarvis_token_usage').insert({
      ...target,
      request_id: requestId,
      user_id: user.userId,
      simulated: false,
      purpose: 'assistant_chat',
      status: 'completed',
      cost_kind: 'confirmed',
      charged_micros: 24,
      reserved_micros: 32,
      lease_until: new Date(),
    });
    const route = { provider: provider.key, model: target.model_id };
    await store('jarvis_system').update({ routes: { assistant_chat: route }, version: 2 });
    const initial = await request(session, '/admin/ai');
    assert.equal(initial.migrationRequired, true);
    assert.equal(initial.routes.assistant_chat.model, target.model_id);
    assert.deepEqual(initial.providers[0].catalog, []);
    assert.equal(initial.providers[0].models[0].id, target.model_id);
    const history = await request(session, '/admin/ai/requests?q=existing');
    assert.equal(history[0].request_id, requestId);
    assert.equal((await request(session, '/admin/ai/costs?group=feature'))[0].reported, '24');
    const path = '/admin/ai/routes/assistant_chat';
    for (const [url, method] of [
      [path, 'PUT'],
      ['/admin/ai/providers/inferhub/test', 'POST'],
      ['/admin/ai/providers/inferhub', 'DELETE'],
    ]) {
      const result = await request(session, url, method, { route: 'off' }, 503);
      assert.equal(result.error.code, 'AI_MIGRATION_REQUIRED');
    }
    assert.deepEqual((await store('jarvis_system').first()).routes, { assistant_chat: route });
    await store.migrate.latest();
    assert.equal((await request(session, '/admin/ai')).migrationRequired, false);
    assert.deepEqual(await request(session, '/admin/ai/requests?q=existing'), history);
    await request(session, path, 'PUT', { route: 'off' });
  } finally {
    origin = original;
    await server?.close();
    await store.destroy();
    await root.raw('drop schema if exists ?? cascade', [legacy]);
  }
});

test('probe outcomes match the trace, honor refreshed model metadata and keep private validation data out of logs', async (t) => {
  const path = '/admin/ai/providers/inferhub';
  const id = 'gemini-3.8-flash';
  const sensitive = 'sensitive-test-value';
  const calls = [];
  const user = await login('owner');
  const entry = await request(user, '/admin/ai');
  const provider = entry.providers.find((p) => p.key === 'inferhub');
  const saved = provider.models.find((m) => m.id === id);
  await request(user, path, 'PUT', {
    name: 'InferHub',
    enabled: true,
    key: secret(),
    options: { temperature: 0.6 },
    models: [saved],
  });
  const route = '/admin/ai/routes/assistant_chat';
  const previous = (await request(user, '/admin/ai')).routes.assistant_chat;
  await request(user, route, 'PUT', { route: { provider: 'inferhub', model: id } });
  const hints = { owned_by: 'alias', output_modality: 'text', secret: sensitive };
  t.mock.method(global, 'fetch', async (url, options) => {
    if (url.endsWith('/models')) return Response.json({ data: [{ id, ...hints }] });
    calls.push(JSON.parse(options.body));
    if (calls.length === 1)
      return Response.json(
        { detail: [{ loc: ['body', 'max_tokens'], msg: sensitive, input: sensitive }] },
        { status: 422 },
      );
    return Response.json({
      choices: [{ message: { content: 'OK' } }],
      usage: { prompt_tokens: 9, completion_tokens: 1, cost: '0.000015' },
    });
  });
  await request(user, path + '/test', 'POST', {});
  const rejected = await request(user, path + '/prompt', 'POST', { model: id, prompt: sensitive }, 409);
  assert.equal(rejected.error.code, 'PROVIDER_REJECTED');
  assert.match(rejected.error.message, /HTTP 422.*max_tokens/);
  assert.ok(rejected.error.traceId);
  const [failure] = await request(user, '/admin/ai/requests?trace=' + rejected.error.traceId);
  assert.equal(failure.cost_kind, 'held');
  assert.equal(failure.exchanges[0].hint, rejected.error.message);
  assert.equal(failure.exchanges[0].settings, 'max_tokens=1024 · stream=false · temperature=0.6');
  assert.equal(failure.exchanges.length, 1);
  const [cost] = await request(user, '/admin/ai/costs?trace=' + rejected.error.traceId);
  assert.ok(Number(cost.held) > 0);
  assert.equal(cost.pending, null);
  assert.equal(cost.reported, null);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].max_tokens, 1024);
  assert.equal(calls[0].temperature, 0.6);

  Object.assign(hints, {
    max_output_tokens: 512,
    supported_parameters: ['max_completion_tokens'],
    supports_temperature: false,
  });
  await request(user, path + '/test', 'POST', {});
  const updated = await request(user, '/admin/ai');
  assert.equal(updated.providers.find((p) => p.key === 'inferhub').hints[id].alias, true);
  assert.equal(calls.length, 1);
  const passed = await request(user, route + '/prompt', 'POST', {
    prompt: sensitive,
    version: updated.version,
  });
  assert.equal(passed.text, 'OK');
  assert.equal(calls.length, 2);
  assert.equal(calls[1].model, id);
  assert.equal(calls[1].max_completion_tokens, 512);
  assert.equal(calls[1].max_tokens, undefined);
  assert.equal(calls[1].temperature, undefined);
  assert.equal(calls[1].stream, false);
  const events = await request(user, '/admin/audit');
  for (const [requestId, outcome] of [
    [failure.request_id, 'failed'],
    [passed.requestId, 'success'],
  ]) {
    assert.deepEqual(
      events.filter((x) => x.detail.request_id === requestId).map((x) => x.detail.result),
      [outcome, 'started'],
    );
  }
  assert.equal(
    events.find((x) => x.detail.trace_id === rejected.error.traceId).detail.error_code,
    'PROVIDER_REJECTED',
  );
  assert.doesNotMatch(JSON.stringify([failure, rejected, updated, events]), new RegExp(sensitive));

  hints.output_modality = 'image';
  await request(user, path + '/test', 'POST', {});
  const incompatible = await request(
    user,
    route + '/prompt',
    'POST',
    { prompt: sensitive, version: updated.version },
    409,
  );
  assert.equal(incompatible.error.code, 'MODEL_CAPABILITY');
  assert.equal(calls.length, 2);
  await request(user, route, 'PUT', { route: previous ?? 'inherit' });
});

test('Standard pricing persists, reserves budget and requires reported costs for probes, routes and chat', async (t) => {
  const actor = await login('owner');
  const path = '/admin/ai/providers/inferhub';
  const routePath = '/admin/ai/routes/assistant_chat';
  const previous = (await request(actor, '/admin/ai')).routes.assistant_chat;
  const model = {
    id: 'ag/gemini-3.8-flash-high',
    name: 'Chat',
    enabled: true,
    streaming: true,
    maxInputTokens: 8192,
    maxOutputTokens: 1024,
    timeoutMs: 15000,
    providerPricing: true,
  };
  const payload = { enabled: true, name: 'InferHub', models: [model], key: secret() };
  for (const invalid of [
    { adaptiveBidding: true },
    { inputMicrosPerMillion: 1234 },
    { inputMicrosPerMillion: 1, outputMicrosPerMillion: 2 },
    { providerPricing: false, inputMicrosPerMillion: 0, outputMicrosPerMillion: 0 },
  ])
    await request(actor, path, 'PUT', { ...payload, models: [{ ...model, ...invalid }] }, 400);
  await request(actor, '/admin/ai/providers/openai', 'PUT', payload, 409);
  await request(actor, path, 'PUT', payload);
  const snapshot = async () => (await request(actor, '/admin/ai')).providers.find((p) => p.key === 'inferhub');
  const persisted = (await snapshot()).models.find((m) => m.id === model.id);
  assert.equal(persisted.providerPricing, true);
  const save = (m) => request(actor, path, 'PUT', { name: 'InferHub', enabled: true, models: [m] });
  await save(persisted);
  await request(actor, routePath, 'PUT', {
    route: {
      provider: 'inferhub',
      model: model.id,
      fallbacks: [{ provider: 'openai', model: 'test-structured' }],
    },
  });
  const calls = [];
  let outcome = 'success';
  const offers = { input_usd_per_million: 1, output_usd_per_million: 2 };
  t.mock.method(global, 'fetch', async (url, init) => {
    if (url.endsWith('/models')) return Response.json({ data: [{ id: model.id, pricing: offers }] });
    const body = JSON.parse(init.body);
    calls.push({ body, headers: init.headers });
    if (outcome === 'capacity')
      return Response.json(
        { error: { type: 'no_capacity', source: 'inferhub', error_class: 'rate_limit' } },
        { status: 503 },
      );
    const usage = { prompt_tokens: 9, completion_tokens: 122, ...(outcome === 'success' && { cost: 0.00001857 }) };
    if (!body.stream) return Response.json({ choices: [{ message: { content: 'OK' } }], usage });
    return new Response(
      'data: ' + JSON.stringify({ choices: [{ delta: { content: 'OK' } }], usage }) + '\n\ndata: [DONE]\n\n',
      {
        headers: { 'content-type': 'text/event-stream' },
      },
    );
  });
  const probe = () => request(actor, path + '/prompt', 'POST', { model: model.id, prompt: 'test' });
  const first = await probe();
  assert.equal(first.text, 'OK');
  assert.equal(calls[0].body.stream, true);
  assert.equal(first.usage.costKind, 'confirmed');
  assert.equal(first.usage.chargedMicros, 19);
  const firstRow = await db('jarvis_token_usage').where({ request_id: first.requestId }).first();
  assert.ok(Number(firstRow.reserved_micros) > 10);
  assert.equal(firstRow.exchanges[0].pricing, 'standard');
  assert.equal(firstRow.exchanges[0].bid, undefined);
  await request(actor, path + '/test', 'POST', {});
  outcome = 'missing cost';
  const run = await app
    .get(BrainService)
    .chat(actor.userId, randomUUID(), [{ role: 'user', content: 'test' }], AbortSignal.timeout(3000));
  const reply = await run.execute();
  assert.equal(reply.usage.costKind, 'held');
  assert.equal(reply.usage.chargedMicros, 10240);
  outcome = 'capacity';
  const version = (await request(actor, '/admin/ai')).version;
  const failure = await request(actor, routePath + '/prompt', 'POST', { prompt: 'test', version }, 409);
  assert.equal(failure.error.code, 'PROVIDER_SATURATED');
  assert.match(failure.error.message, /no_capacity/);
  const rows = await request(actor, '/admin/ai/requests?trace=' + failure.error.traceId);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].cost_kind, 'held');
  assert.equal(calls.length, 3);
  for (const c of calls) {
    assert.equal(c.body.model, model.id);
    assert.deepEqual(Object.keys(c.headers).sort(), ['Authorization', 'Content-Type']);
  }
  outcome = 'success';
  await save({ ...model, streaming: false });
  await probe();
  assert.equal(calls.at(-1).body.stream, false);
  assert.equal(calls.at(-1).headers['x-max-input-price'], undefined);
  await save({ ...model, providerPricing: false, inputMicrosPerMillion: 50000, outputMicrosPerMillion: 150000 });
  await probe();
  assert.equal(calls.at(-1).headers['x-max-input-price'], '0.050000');
  assert.equal(calls.at(-1).headers['x-max-output-price'], '0.150000');
  await request(actor, routePath, 'PUT', { route: previous ?? 'inherit' });
});

test('General Assistant distinguishes empty answers, length limits and interrupted streams without replay', async (t) => {
  const actor = await login('owner');
  const user = await signup('stream-reader');
  const path = '/admin/ai/routes/assistant_chat';
  const previous = (await request(actor, '/admin/ai')).routes.assistant_chat;
  const model = {
    id: 'ds/deepseek-flash', name: 'DeepSeek', enabled: true, streaming: true, providerPricing: true,
    maxInputTokens: 8192, maxOutputTokens: 1024, timeoutMs: 15000,
  };
  await request(actor, '/admin/ai/providers/inferhub', 'PUT', {
    name: 'InferHub', enabled: true, key: secret(), models: [model],
  });
  const route = {
    provider: 'inferhub', model: model.id, maxOutputTokens: 64,
    fallbacks: [{ provider: 'openai', model: 'test-structured' }],
  };
  await request(actor, path, 'PUT', { route });
  let calls = 0;
  let finish;
  let visible;
  let done;
  const hidden = 'sensitive-provider-field';
  t.mock.method(global, 'fetch', async (url, init) => {
    calls++;
    const body = JSON.parse(init.body);
    assert.equal(body.model, model.id);
    assert.equal(body.max_tokens, 64);
    const events = [
      { choices: [{ delta: { reasoning_content: hidden, content: visible }, finish_reason: finish }] },
      { choices: [], usage: { prompt_tokens: 150, completion_tokens: 64, cost: 0.000010 } },
    ];
    return new Response(
      events.map((event) => 'data: ' + JSON.stringify(event) + '\n\n').join('') + (done ? 'data: [DONE]' : ''),
      { headers: { 'content-type': 'text/event-stream' } },
    );
  });
  for (const [reason, text, terminal, code] of [
    ['length', null, true, 'OUTPUT_LIMIT_REACHED'],
    [hidden, '', true, 'EMPTY_PROVIDER_RESPONSE'],
    ['stop', 'Partial', false, 'INCOMPLETE_PROVIDER_STREAM'],
    ['stop', 'Complete answer', true, null],
  ]) {
    finish = reason;
    visible = text;
    done = terminal;
    const expectedCalls = calls + 1;
    const { id } = await request(user, '/conversations', 'POST', {}, 201);
    const requestId = randomUUID();
    const response = await localFetch(origin + '/ai/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + user.accessToken },
      body: JSON.stringify({ requestId, conversationId: id, message: 'Which engineering skills can I improve?' }),
    });
    const events = (await response.text()).trim().split('\n').map((line) => JSON.parse(line));
    assert.equal(calls, expectedCalls);
    const { turns } = await request(user, '/conversations/' + id);
    const [row] = await request(actor, '/admin/ai/requests?q=' + requestId);
    assert.equal(row.error_code, code);
    assert.equal(row.cost_kind, 'confirmed');
    assert.equal(Number(row.cost), 10);
    assert.equal(Number(row.output_tokens), 64);
    const [exchange] = row.exchanges;
    assert.match(exchange.settings, /max_tokens=64 · stream=true/);
    assert.equal(exchange.finish, reason === hidden ? undefined : reason);
    if (code) {
      assert.equal(events.at(-1).error.code, code);
      assert.equal(turns[0].error.code, code);
      assert.equal(turns[0].response, '');
      assert.ok(exchange.hint);
    } else {
      assert.equal(events.at(-1).type, 'done');
      assert.equal(turns[0].response, text);
    }
    assert.doesNotMatch(JSON.stringify({ row, turns, events }), /sensitive-provider-field/);
  }
  await request(actor, path, 'PUT', { route: previous ?? 'inherit' });
});

test('dev:news opts into the local workers without enabling mock services or changing deployment settings', () => {
  const { readNewsConfig } = require('../dist/config');
  const env = {
    JARVIS_JWT_SECRET: secret(), JARVIS_AI_MODE: 'mock', JARVIS_PUSH_MODE: 'mock',
    JARVIS_LAPSE_MODE: 'mock', JARVIS_WEB_SEARCH_MODE: 'mock', JARVIS_DISCOVERY_SCHEDULER: 'false',
  };
  const local = readNewsConfig(env);
  for (const name of ['discovery', 'topics', 'radar', 'proactive']) assert.equal(local[name].enabled, true);
  assert.equal(local.topics.mode, 'disabled');
  assert.equal(local.plugins.mode, 'disabled');
  assert.equal(local.proactive.pushMode, 'disabled');
  assert.equal(local.ai.mode, 'disabled');
  assert.equal(readConfig(env).discovery.enabled, false);
  assert.throws(() => readNewsConfig({ ...env, VERCEL: '1' }), /Cron/);
  assert.throws(() => readNewsConfig({ ...env, NODE_ENV: 'production' }), /Cron/);
});

test('a dedicated feed reaches its subscriber and briefing on validation without a poll or ranking tick', async (t) => {
  const { SecureFeedHttp } = require('../dist/discovery/http');
  const { ProactiveEngine } = require('../dist/proactive/engine');
  const actor = await login('owner');
  const auth = app.get(require('../dist/auth').AuthService);
  const viewer = await auth.register({ email: 'feeds@example.test', displayName: 'Reader', password });
  const other = await auth.register({ email: 'otherfeeds@example.test', displayName: 'Other', password });
  const follow = async (user, name) => {
    const { id: topicId } = await db('jarvis_topics').where({ name }).first('id');
    await request(user, '/channels/onboarding/complete', 'POST', {
      occupationStatus: 'working', occupation: 'Engineer', timezone: 'Etc/UTC', timezoneAuto: false,
      briefing: true, briefingTime: '07:00', push: false, sourceDiscoveryConsent: false, selections: [{ topicId }],
    });
    return topicId;
  };
  const topicId = await follow(viewer, 'Cloud Computing');
  const otherId = await follow(other, 'Technology');
  const endpoint = 'https://publisher.example/latest';
  const url = 'https://publisher.example/release';
  const transport = t.mock.method(SecureFeedHttp.prototype, 'fetch', async () => ({
    url: new URL(endpoint), status: 200, etag: '"version1"',
    body: '<rss version="2.0"><channel><title>Announcements</title><item><title>New database regions</title>' +
      '<link>' + url + '</link></item></channel></rss>',
  }));
  const body = { topicId, endpoint, wholeFeed: true };
  await request(viewer, '/admin/sources', 'POST', body, 403);
  assert.equal(transport.mock.callCount(), 0);
  const added = await request(actor, '/admin/sources', 'POST', body, 201);
  assert.equal(added.imported, 1);
  assert.equal(added.recent, 1);
  assert.equal(transport.mock.callCount(), 1);
  const source = await db('jarvis_sources').where({ id: added.id }).first();
  assert.ok(+source.next_poll_at > +source.last_successful_poll_at);
  assert.equal(source.http_etag, '"version1"');
  assert.equal((await request(actor, '/admin/sources', 'POST', body, 201)).imported, null);
  await request(actor, '/admin/sources', 'POST', { topicId: otherId, endpoint }, 201);
  const logs = await db('jarvis_polling_logs').where({ source_id: added.id });
  assert.equal(logs.length, 1);
  assert.equal(logs[0].outcome, 'success');
  assert.equal(logs[0].new_articles, 1);
  const feed = async (user) => (await request(user, '/radar/feed')).items.map((item) => item.title);
  assert.ok((await feed(viewer)).includes('New database regions'));
  assert.ok(!(await feed(other)).includes('New database regions'));
  const topic = (await request(actor, '/admin/topics')).find((row) => row.id === topicId);
  assert.ok(Number(topic.articles) > 0);
  const queued = await request(viewer, '/briefings/refresh', 'POST', undefined, 202);
  assert.equal(await app.get(ProactiveEngine).runOne('briefings', AbortSignal.timeout(5000), new Date(), viewer.userId), 'ready');
  const detail = await request(viewer, '/briefings/' + queued.id);
  assert.ok(detail.articles.some((story) => story.url === url));
  await request(actor, '/admin/sources', 'POST', { ...body, wholeFeed: false }, 201);
  assert.ok(!(await feed(viewer)).includes('New database regions'));
});
