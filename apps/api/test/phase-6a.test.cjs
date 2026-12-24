const assert = require('node:assert/strict');
const { randomBytes, randomUUID } = require('node:crypto');
const { setTimeout: delay } = require('node:timers/promises');
const { before, after, test } = require('node:test');
const knex = require('knex');
const { createApp } = require('../dist/app');
const { readConfig } = require('../dist/config');
const { MockProvider } = require('../dist/ai/providers');
const { action } = require('../dist/plugins/contracts');
const { PluginService } = require('../dist/plugins/service');
const { MockLapse, nextMonth } = require('../dist/plugins/lapse');
const { parseTool } = require('../dist/plugins/routing');
const { ProactiveEngine } = require('../dist/proactive/engine');
const { localTime, daysAfter } = require('../dist/proactive/time');

const local = require('../knexfile.cjs');
const schema = 'jarvis_plugin_test_' + randomBytes(6).toString('hex');
const migration = '202611290008_phase_6a_plugins.cjs';
const jwt = randomBytes(32).toString('hex');
const key = randomBytes(32).toString('hex');
const model = { id: 'mock/plugins', name: 'Plugin fixture', enabled: true, streaming: true, structuredOutput: true,
  maxInputTokens: 4096, maxOutputTokens: 512, timeoutMs: 1000, inputMicrosPerMillion: 1000000, outputMicrosPerMillion: 1000000 };
const env = { JARVIS_JWT_SECRET: jwt, JARVIS_PLUGIN_KEY: key, JARVIS_LAPSE_MODE: 'mock', JARVIS_LAPSE_MOCK_WRITES: 'true',
  JARVIS_PLUGIN_REQUESTS_PER_MINUTE: '30', JARVIS_AI_MODE: 'mock', JARVIS_AI_MODELS_JSON: JSON.stringify([model]),
  JARVIS_AI_ROUTES_JSON: JSON.stringify({ assistant_chat: model.id, plugin_routing: model.id }), JARVIS_AI_REQUESTS_PER_MINUTE: '20' };
const config = readConfig(env);
const active = () => new AbortController().signal;
const today = () => localTime(new Date(), 'Asia/Jakarta').day;

class Probe extends MockProvider {
  routes = [];
  chats = [];
  async complete(request, signal) {
    if (request.structured?.name === 'jarvis_plugin_route') this.routes.push(request.messages);
    return super.complete(request, signal);
  }

  async *stream(request, signal) {
    this.chats.push(request.messages);
    yield* super.stream(request, signal);
  }
}
const probe = new Probe(0);
const adapter = new MockLapse();
let admin, db, app, base, engine, owner, stranger, chatId, readId, priorActivity;
async function boot(configuration = config, provider = probe) {
  app = await createApp(db, configuration, true, provider);
  await app.listen(0, '127.0.0.1');
  base = await app.getUrl();
  engine = app.get(PluginService);
}
async function request(path, user, method = 'GET', body, expected = 200) {
  const response = await fetch(base + path, { method, headers: {
    ...(user ? { Authorization: 'Bearer ' + user.accessToken } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}),
  }, body: body ? JSON.stringify(body) : undefined });
  const data = response.status === 204 ? null : response.headers.get('content-type')?.includes('ndjson')
    ? (await response.text()).trim().split('\n').map(line => JSON.parse(line)) : await response.json();
  assert.equal(response.status, expected, JSON.stringify(data));
  return data;
}
async function createUser(name) {
  const user = await request('/auth/register', null, 'POST',
    { email: name + '@example.test', password: 'local-fixture-only', displayName: 'Plugin fixture' }, 201);
  await request('/profile/onboarding', user, 'POST', { displayName: 'Plugin fixture', timezone: 'Asia/Jakarta', language: 'English', interests: [], goals: [] });
  return user;
}
const connect = user => request('/plugins/lapse/connect', user, 'POST', { mode: 'mock' });
const scope = (user, name, granted = true) => request('/plugins/lapse/permissions/' + encodeURIComponent(name), user, 'PATCH', { granted });
const createChat = async user => (await request('/conversations', user, 'POST', {}, 201)).id;
const send = (user, conversationId, message, requestId = randomUUID(), status = 200) =>
  request('/ai/chat', user, 'POST', { conversationId, message, requestId }, status);
const stage = (user, tool, args, requestId = randomUUID(), expected = 202) =>
  request('/plugins/lapse/actions', user, 'POST', { tool, args, requestId }, expected);
const doDecision = (user, id, decision = 'confirm', status = 200) =>
  request('/plugin-actions/' + id + '/decision', user, 'POST', { decision }, status);
const get = (user, id, expected = 200) => request('/plugin-actions/' + id, user, 'GET', undefined, expected);
const toolEvent = lines => lines.find(row => row.type === 'tool')?.activity;
const example = (name = 'Domain renewal') => ({ itemName: name, mcId: 1, expiryDate: daysAfter(today(), 9), expiryType: 'ONCE' });

before(async () => {
  assert.equal(local.connection.host, '127.0.0.1');
  assert.equal(local.connection.database, 'jarvis_dev');
  admin = knex(local);
  await admin.raw('create schema ??', [schema]);
  db = knex({ ...local, searchPath: [schema], migrations: { ...local.migrations, schemaName: schema } });
  assert.ok((await db.migrate.latest())[1].includes(migration));
  await boot();
});
after(async () => {
  try {
    if (app) await app.close();
    if (db && await db.schema.hasTable('jarvis_plugins')) {
      await db.migrate.down({ name: '202612250019_intelligence.cjs' });
      await db.migrate.down({ name: '202612230017_consumer.cjs' });
      await db.migrate.down({ name: '202612220016_v2.cjs' });
      assert.deepEqual((await db.migrate.down({ name: migration }))[1], [migration]);
      assert.equal(await db.schema.hasTable('jarvis_plugins'), false);
      assert.equal(await db.schema.hasColumn('jarvis_messages', 'local_only'), false);
      assert.ok((await db('jarvis_messages').where({ context_suppressed: true, role: 'user' })).length > 0);
      assert.equal(await db.schema.hasTable('jarvis_briefings'), true);
      assert.equal(await db.schema.hasTable('jarvis_notifications'), true);
    }
  } finally {
    if (db) await db.destroy();
    if (admin) {
      await admin.raw('drop schema if exists ?? cascade', [schema]);
      await admin.destroy();
    }
  }
});

test('approved catalog and owned scopes, with no credentials exposed or granted on connect', async () => {
  await request('/plugins', null, 'GET', undefined, 401);
  owner = await createUser('plugin-owner');
  stranger = await createUser('plugin-stranger');
  chatId = await createChat(owner);
  const [plugin] = await request('/plugins', owner);
  assert.equal(plugin.slug, 'lapse');
  assert.equal(plugin.liveAvailable, false);
  assert.equal(plugin.mode, 'mock');
  assert.equal(plugin.connected, false);
  await request('/plugins/lapse/connect', owner, 'POST', { mode: 'live', password: 'blocked' }, 400);
  await request('/plugins/github', owner, 'GET', undefined, 404);
  assert.equal((await connect(owner)).state, 'connected');
  await connect(owner);
  const connection = await request('/plugins/lapse', owner);
  assert.ok(connection.permissions.every(item => !item.granted));
  assert.doesNotMatch(JSON.stringify(connection), /credential|external_identity|vault|password|mock:/i);
  assert.equal((await request('/plugins/lapse', stranger)).connected, false);
  assert.equal((await db('jarvis_plugin_connections').where({ user_id: owner.userId })).length, 1);
  const denied = toolEvent(await send(owner, chatId, 'What subscriptions expire next month?'));
  assert.equal(denied.state, 'denied');
  assert.equal(denied.result, undefined);
  await scope(owner, 'items:read');
  assert.equal((await request('/plugins/lapse', owner)).permissions.find(item => item.scope === 'items:read').granted, true);
});

test('next-month requests are grounded, persistent, and omitted from external chat history', async () => {
  readId = randomUUID();
  priorActivity = toolEvent(await send(owner, chatId, 'What subscriptions expire next month?', readId));
  assert.equal(priorActivity.state, 'succeeded');
  assert.equal(priorActivity.mode, 'mock');
  assert.deepEqual({ from: priorActivity.result.from, to: priorActivity.result.to }, nextMonth(today()));
  assert.ok(priorActivity.result.items.some(item => item.name === 'Design library subscription'));
  assert.ok(priorActivity.result.items.every(item => item.category === 'Subscriptions'));
  assert.equal(probe.routes.length, 0);
  assert.equal(probe.chats.length, 0);
  await get(stranger, priorActivity.id, 404);
  await request('/conversations/' + chatId, stranger, 'GET', undefined, 404);
  await send(owner, chatId, 'What subscriptions expire next month?', readId, 409);
  await app.close();
  await boot();
  const saved = (await request('/conversations/' + chatId, owner)).turns.find(turn => turn.id === readId);
  assert.equal(saved.activity.id, priorActivity.id);
  assert.deepEqual(saved.activity.result, priorActivity.result);
  const secret = await db('jarvis_plugin_executions').where({ id: priorActivity.id }).first('sealed_result');
  assert.doesNotMatch(secret.sealed_result, /Design library|subscription/);
  await send(owner, chatId, 'Summarize the previous discussion.');
  assert.doesNotMatch(JSON.stringify(probe.chats.at(-1)), /Design library|expire next month|Here are the results/);
  assert.equal((await db('jarvis_messages').where({ conversation_id: chatId, local_only: true, extraction_state: 'pending' })).length, 0);
});

test('bounded arguments, tool allowlist, calendar semantics and cross-account item access', async () => {
  await stage(owner, 'system.run', { command: 'unsupported' }, randomUUID(), 400);
  await stage(owner, 'lapse.items.delete', {}, randomUUID(), 400);
  await stage(owner, 'lapse.items.upcoming', { from: '2027-02-31', to: '2027-03-01' }, randomUUID(), 400);
  await stage(owner, 'lapse.items.summary', { from: '2027-01-01', to: '2027-06-01' }, randomUUID(), 400);
  await stage(owner, 'lapse.items.list', { limit: 400, url: 'https://example.test' }, randomUUID(), 400);
  await stage(owner, 'lapse.items.get', { itemId: priorActivity.result.items[0].id, userId: stranger.userId }, randomUUID(), 400);
  assert.deepEqual(parseTool('What items expire next month?', '2026-12-27').args, { from: '2027-01-01', to: '2027-01-31', categoryId: undefined });
  assert.equal(parseTool('Do not check Lapse expirations', '2026-12-27'), null);
  assert.throws(() => parseTool('What items expire next 300 days?', '2026-12-27'));
  await connect(stranger);
  await scope(stranger, 'items:read');
  const foreign = await stage(stranger, 'lapse.items.get', { itemId: priorActivity.result.items[0].id });
  assert.equal(foreign.state, 'failed');
  assert.equal(foreign.code, 'PLUGIN_ITEM');
  assert.equal(foreign.result, undefined);
});

test('writes require separate exact confirmation, take effect once and are scoped independently', async () => {
  const n = (await db('jarvis_plugin_mock_items').where({ user_id: owner.userId })).length;
  let proposed = toolEvent(await send(owner, chatId, `Create expiration item "Domain renewal" on ${example().expiryDate} in category 1`));
  assert.equal(proposed.state, 'denied');
  assert.equal(proposed.change, undefined);
  await scope(owner, 'items:create');
  proposed = toolEvent(await send(owner, chatId, `Create expiration item "Domain renewal" on ${example().expiryDate} in category 1`));
  assert.equal(proposed.state, 'pending');
  assert.deepEqual(proposed.change, example());
  assert.equal((await db('jarvis_plugin_mock_items').where({ user_id: owner.userId })).length, n);
  await request('/plugin-actions/' + proposed.id + '/decision', owner, 'POST', { decision: 'confirm', args: { itemName: 'Changed' } }, 400);
  await doDecision(stranger, proposed.id, 'confirm', 404);
  const outcomes = await Promise.all([doDecision(owner, proposed.id), doDecision(owner, proposed.id)]);
  assert.ok(outcomes.some(result => result.state === 'succeeded'));
  const done = await get(owner, proposed.id);
  const item = done.result.items[0];
  assert.equal(done.state, 'succeeded');
  assert.equal(item.name, 'Domain renewal');
  assert.equal((await db('jarvis_plugin_mock_items').where({ user_id: owner.userId })).length, n + 1);

  await scope(owner, 'items:update');
  const rename = await stage(owner, 'lapse.items.update', { itemId: item.id, version: item.version, itemName: 'Domain billing' });
  assert.equal((await doDecision(owner, rename.id)).result.items[0].name, 'Domain billing');
  await scope(owner, 'items:renew');
  const renewal = await stage(owner, 'lapse.items.renew', { itemId: item.id, expected_expiry_date: item.effectiveExpiryDate,
    new_expiry_date: daysAfter(item.effectiveExpiryDate, 30) });
  assert.equal((await doDecision(owner, renewal.id)).result.items[0].effectiveExpiryDate, daysAfter(item.effectiveExpiryDate, 30));
  const stale = await stage(owner, 'lapse.items.renew', { itemId: item.id, expected_expiry_date: item.effectiveExpiryDate,
    new_expiry_date: daysAfter(item.effectiveExpiryDate, 45) });
  assert.equal((await doDecision(owner, stale.id)).code, 'PLUGIN_CONFLICT');
});

test('expired, damaged and ambiguous actions are fenced and do not replay', async () => {
  await scope(stranger, 'items:create');
  const now = new Date();
  const expired = await engine.run(stranger.userId, randomUUID(), action('lapse.items.create', example('Expired')), { origin: 'manual' }, active(), now);
  assert.equal((await engine.decide(stranger.userId, expired.id, 'confirm', active(), new Date(+now + 301000))).state, 'expired');

  const requestId = randomUUID();
  const staged = await stage(stranger, 'lapse.items.create', example('Original'), requestId);
  assert.equal((await stage(stranger, 'lapse.items.create', example('Original'), requestId)).id, staged.id);
  await stage(stranger, 'lapse.items.create', example('Different'), requestId, 409);
  await db('jarvis_plugin_executions').where({ id: staged.id }).update({ sealed_arguments: 'modified-blob' });
  assert.equal((await doDecision(stranger, staged.id)).code, 'PLUGIN_PAYLOAD');

  let calls = 0;
  const unknown = new PluginService(db, config, { slug: 'lapse', mode: 'mock', async execute(tx, conn, call, zone, time, signal) {
    calls++;
    // Even a side effect staged by this local adapter rolls back if its response is unverifiable.
    await adapter.execute(tx, conn, call, zone, time, signal);
    return { secret: 'very-private-simulated-response', items: [] };
  } });
  const pending = await unknown.run(stranger.userId, randomUUID(), action('lapse.items.create', example('Unverifiable')), { origin: 'manual' }, active());
  const first = await unknown.decide(stranger.userId, pending.id, 'confirm', active());
  const again = await unknown.decide(stranger.userId, pending.id, 'confirm', active());
  assert.equal(first.state, 'ambiguous');
  assert.equal(again.state, 'ambiguous');
  assert.equal(calls, 1);
  assert.ok(!(await db('jarvis_plugin_mock_items').where({ user_id: stranger.userId })).some(row => row.item.name === 'Unverifiable'));
  assert.doesNotMatch(JSON.stringify(await request('/plugins/lapse/audit', stranger)), /Original|Unverifiable|secret|very-private|token|cipher/i);
});

test('cancelled execution and rate limit do not dispatch further tool work', async () => {
  let entered;
  const started = new Promise(resolve => { entered = resolve; });
  const signal = new AbortController();
  const slow = new PluginService(db, config, { slug: 'lapse', mode: 'mock', async execute(_tx, _conn, _call, _zone, _now, cancel) {
    entered();
    await delay(4000, undefined, { signal: cancel });
    return {};
  } });
  const pending = slow.run(stranger.userId, randomUUID(), action('lapse.items.list', {}), { origin: 'manual' }, signal.signal);
  await Promise.race([started, delay(2000).then(() => assert.fail('Mock did not start'))]);
  signal.abort();
  assert.equal((await pending).state, 'cancelled');
  const limited = new PluginService(db, { ...config, plugins: { ...config.plugins, attempts: 1 } }, null);
  await assert.rejects(limited.run(stranger.userId, randomUUID(), action('lapse.items.list', {}), { origin: 'manual' }, active()), error => error.getStatus() === 429);
});

test('opted-in routing sends only structural features and falls back under budget limits', async () => {
  await request('/preferences', owner, 'PATCH', { privacy: { pluginRoutingAi: true } });
  const privatePrompt = 'What subscriptions expire next month for my Private project Omega?';
  const requestId = randomUUID();
  assert.equal(toolEvent(await send(owner, chatId, privatePrompt, requestId)).state, 'succeeded');
  assert.ok(probe.routes.length > 0);
  assert.doesNotMatch(JSON.stringify(probe.routes), /Omega|Design library|202[0-9]-[0-9][0-9]|plugin-owner|@example/);
  const ledger = await db('jarvis_token_usage').where({ user_id: owner.userId, purpose: 'plugin_routing', request_id: requestId }).first();
  assert.equal(ledger.simulated, true);
  assert.ok(Number(ledger.charged_micros) > 0);
  await request('/preferences', stranger, 'PATCH', { privacy: { pluginRoutingAi: true } });
  await db('jarvis_budgets').insert({ scope_key: stranger.userId, user_id: stranger.userId, period: 'daily', limit_micros: 0 });
  const calls = probe.routes.length;
  const activity = toolEvent(await send(stranger, await createChat(stranger), 'What subscriptions expire next month?'));
  assert.equal(activity.state, 'succeeded');
  assert.equal(probe.routes.length, calls);
});

test('briefing opt-in is independent and revoking read access removes both new use and saved results', async () => {
  await scope(owner, 'briefing:read');
  await db('jarvis_proactive_policy').where({ singleton: true }).update({ briefing_local_time: '00:00' });
  await request('/preferences', owner, 'PATCH', { notifications: { briefing: true } });
  const now = new Date(Date.now() + 1000);
  assert.equal(await app.get(ProactiveEngine).runOne('briefings', active(), now, owner.userId), 'ready');
  const brief = await request('/briefings/latest', owner);
  assert.ok(brief.briefing.pluginActivity.result.items.length > 0);
  assert.ok(brief.briefing.pluginActivity.result.items.length <= 3);
  assert.equal((await db('jarvis_plugin_executions').where({ user_id: owner.userId, origin: 'briefing' })).length, 1);
  assert.equal(await app.get(ProactiveEngine).runOne('briefings', active(), now, owner.userId), 'idle');

  await scope(owner, 'items:read', false);
  assert.equal((await request('/briefings/latest', owner)).briefing.pluginActivity, null);
  const saved = (await request('/conversations/' + chatId, owner)).turns.find(turn => turn.id === readId);
  assert.equal(saved.activity.result, undefined);
  assert.equal(toolEvent(await send(owner, chatId, 'What subscriptions expire next month?')).state, 'denied');
  await request('/plugins/lapse/connection', owner, 'DELETE', undefined, 204);
  assert.equal((await request('/plugins/lapse', owner)).connected, false);
  assert.equal((await db('jarvis_plugin_mock_items').where({ user_id: owner.userId })).length, 0);
});

test('an empty Lapse range and an unavailable read produce different quiet briefings', async () => {
  const reader = await createUser('quiet-reader');
  await connect(reader);
  await scope(reader, 'items:read');
  await scope(reader, 'briefing:read');
  await request('/preferences', reader, 'PATCH', { notifications: { briefing: true, briefingTime: '00:00', push: false } });
  await db('jarvis_plugin_mock_items').where({ user_id: reader.userId }).delete();
  const now = new Date();
  assert.equal(await app.get(ProactiveEngine).runOne('briefings', active(), now, reader.userId), 'ready');
  const { briefing } = await request('/briefings/latest', reader);
  assert.equal(briefing.lapseStatus, 'empty');
  assert.equal(briefing.pluginActivity, null);
  assert.equal(briefing.articles.length, 0);
  const run = engine.run;
  try {
    engine.run = async () => { throw new Error('test upstream outage'); };
    const next = new Date(+now + 86400000);
    assert.equal(await app.get(ProactiveEngine).runOne('briefings', active(), next, reader.userId), 'ready');
    const history = await request('/briefings', reader);
    const latest = await request('/briefings/' + history.items[0].id, reader);
    assert.equal(latest.lapseStatus, 'unavailable');
    assert.equal(latest.pluginActivity, null);
    assert.equal(latest.articles.length, 0);
  } finally {
    engine.run = run;
  }
});

test('automatic dates clamp at month end and manual renewals keep the confirmed effective date', async () => {
  await scope(stranger, 'items:create');
  await scope(stranger, 'items:renew');
  const automatic = await stage(stranger, 'lapse.items.create', {
    itemName: 'Monthly demo membership', mcId: 1, expiryType: 'RECURRING', expiryDate: '2027-01-31', recurrenceMonths: 1,
  });
  const automaticItem = (await doDecision(stranger, automatic.id)).result.items[0];
  assert.equal(automaticItem.renewalMode, 'AUTOMATIC');
  assert.equal(automaticItem.canRenew, false);
  const february = await stage(stranger, 'lapse.items.upcoming', { from: '2027-02-01', to: '2027-02-28', categoryId: 1 });
  assert.equal(february.result.items.find(item => item.id === automaticItem.id).effectiveExpiryDate, '2027-02-28');
  const unsupported = await stage(stranger, 'lapse.items.renew', { itemId: automaticItem.id,
    expected_expiry_date: '2027-01-31', new_expiry_date: '2027-02-28' });
  assert.equal((await doDecision(stranger, unsupported.id)).code, 'PLUGIN_CONFLICT');

  const manual = await stage(stranger, 'lapse.items.create', { miId: 101, expiryType: 'RECURRING',
    recurrenceMonths: 1, expiryDate: '2027-03-01', renewalMode: 'MANUAL' });
  const manualItem = (await doDecision(stranger, manual.id)).result.items[0];
  assert.equal(manualItem.name, 'Domain renewal');
  const renewal = await stage(stranger, 'lapse.items.renew', { itemId: manualItem.id,
    expected_expiry_date: '2027-03-01', new_expiry_date: '2027-04-01' });
  assert.equal((await doDecision(stranger, renewal.id)).result.items[0].effectiveExpiryDate, '2027-04-01');
});

test('local plugin read works with AI disabled and live mode stays unavailable', async () => {
  await app.close();
  const disabledAi = readConfig({ JARVIS_JWT_SECRET: jwt, JARVIS_PLUGIN_KEY: key, JARVIS_LAPSE_MODE: 'mock' });
  await boot(disabledAi, null);
  const meta = await request('/ai/config', stranger);
  assert.equal(meta.available, false);
  assert.equal(meta.localPlugins, true);
  assert.equal(toolEvent(await send(stranger, await createChat(stranger), 'Show Lapse items')).state, 'succeeded');
  const live = new PluginService(db, { ...config, plugins: { ...config.plugins, mode: 'live' } }, null);
  const [unconfigured] = await live.catalog(stranger.userId);
  assert.equal(unconfigured.mode, 'unavailable');
  assert.equal(unconfigured.unavailableReason, 'setup');
  await assert.rejects(live.connect(stranger.userId, 'lapse'), error => error.getStatus() === 503);
});

test('Lapse public preflight checks the issuer, S256 and delegated read scope without credentials', async () => {
  const { checkLapseIssuer } = require('../dist/plugins/oauth');
  const origin = 'https://lapse.example';
  const metadata = {
    issuer: origin,
    authorization_response_iss_parameter_supported: true,
    authorization_endpoint: origin + '/oauth/authorize',
    token_endpoint: origin + '/oauth/token',
    revocation_endpoint: origin + '/oauth/revoke',
    code_challenge_methods_supported: ['S256'],
    scopes_supported: ['items:read'],
  };
  const check = (overrides, status = 200) => checkLapseIssuer(origin, async (...args) => {
    assert.equal(args.length, 3);
    assert.deepEqual(args.slice(0, 2), [origin, '/.well-known/oauth-authorization-server']);
    return { status, data: { ...metadata, ...overrides } };
  });
  assert.equal((await check({})).ok, true);
  assert.equal((await check({}, 503)).ok, false);
  assert.equal((await check({ issuer: 'https://other.example' })).ok, false);
  assert.equal((await check({ code_challenge_methods_supported: ['plain'] })).ok, false);
  assert.equal((await check({ scopes_supported: [] })).ok, false);
});
