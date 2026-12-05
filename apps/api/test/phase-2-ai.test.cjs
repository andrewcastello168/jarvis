const assert = require('node:assert/strict');
const { after, before, test } = require('node:test');
const { randomBytes, randomUUID } = require('node:crypto');
const { setTimeout: delay } = require('node:timers/promises');
const knex = require('knex');
const { createApp } = require('../dist/app');
const { readConfig } = require('../dist/config');
const { MockProvider } = require('../dist/ai/providers');
const { BrainService } = require('../dist/ai/service');

const local = require('../knexfile.cjs');
const schema = `jarvis_ai_test_${randomBytes(8).toString('hex')}`;
const model = { id: 'mock/accounting', name: 'Accounting fixture', enabled: true, streaming: true, structuredOutput: true,
  maxInputTokens: 1024, maxOutputTokens: 128, timeoutMs: 480, inputMicrosPerMillion: 1000000, outputMicrosPerMillion: 1000000 };
const env = {
  JARVIS_JWT_SECRET: randomBytes(32).toString('hex'), JARVIS_AI_MODE: 'mock',
  JARVIS_AI_MODELS_JSON: JSON.stringify([model]), JARVIS_AI_ROUTES_JSON: '{"assistant_chat":"mock/accounting"}',
  JARVIS_AI_REQUESTS_PER_MINUTE: '5', JARVIS_AI_USER_DAILY_MICROS: '5000',
};
const config = readConfig(env);

class ProbeProvider extends MockProvider {
  mode = 'normal';
  latest;
  constructor() { super(30); }
  async *stream(request, signal) {
    this.latest = request.messages;
    if (this.mode === 'timeout') await delay(2000, undefined, { signal });
    if (this.mode === 'invalid') {
      yield { type: 'delta', text: 'x'.repeat(4096) };
      throw new Error('FixtureSecret private prompt');
    }
    if (this.mode === 'confirmed') {
      yield { type: 'delta', text: 'confirmed fixture' };
      yield { type: 'usage', usage: { inputTokens: 30, outputTokens: 10, cachedTokens: 5, confirmedMicros: 7 } };
      return;
    }
    if (this.mode === 'fault') throw new Error('FixtureSecret authorization and private prompt');
    yield* super.stream(request, signal);
  }
}

const probe = new ProbeProvider();
let admin;
let db;
let app;
let origin;
let created = false;
let migrated = false;

before(async () => {
  assert.equal(local.connection.host, '127.0.0.1');
  assert.equal(local.connection.database, 'jarvis_dev');
  admin = knex(local);
  await admin.raw('create schema ??', [schema]);
  created = true;
  db = knex({ ...local, searchPath: [schema], migrations: { ...local.migrations, schemaName: schema } });
  const [, pending] = await db.migrate.list();
  const names = pending.map(migration => migration.file).filter(name => name < '202612050011_v1_production.cjs');
  const files = [];
  for (const name of names) files.push(...(await db.migrate.up({ name }))[1]);
  migrated = true;
  assert.deepEqual(files, ['202611280001_phase_1b_accounts.cjs', '202611280002_phase_2_ai_engine.cjs', '202611280003_phase_3_assistant.cjs', '202611280004_phase_4a_discovery.cjs', '202611290005_phase_4b_radar.cjs', '202611290006_phase_4c_topics.cjs', '202611290007_phase_5_proactive.cjs', '202611290008_phase_6a_plugins.cjs', '202611290009_phase_7_voice.cjs', '202611290010_retire_speech_usage.cjs']);
  app = await createApp(db, config, true, probe);
  await app.listen(0, '127.0.0.1');
  origin = await app.getUrl();
});

after(async () => {
  try {
    if (app) await app.close();
    if (migrated) {
      const [, files] = await db.migrate.rollback(undefined, true);
      assert.ok(files.includes('202611280002_phase_2_ai_engine.cjs'));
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

function tables() {
  return admin('pg_tables').where({ schemaname: schema }).orderBy('tablename').pluck('tablename');
}

function request(path, { token, method = 'GET', body, signal } = {}) {
  return fetch(origin + path, {
    method, signal,
    headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
}

async function signup(name) {
  const response = await request('/auth/register', { method: 'POST', body: {
    email: `${name}@example.test`, password: 'simulation-password-only', displayName: 'Example Member',
  } });
  assert.equal(response.status, 201);
  return response.json();
}

const prompt = 'private fixture message must never be written to the usage ledger';
async function chat(token, requestId = randomUUID(), messages = [{ role: 'user', content: prompt }], signal) {
  const created = token ? await request('/conversations', { token, method: 'POST', body: {} }) : undefined;
  const conversationId = created ? (await created.json()).id : randomUUID();
  if (created) assert.equal(created.status, 201);
  return request('/ai/chat', { token, signal, method: 'POST', body: { requestId, conversationId, message: messages.at(-1).content } });
}
async function events(response) {
  return (await response.text()).trim().split('\n').map(line => JSON.parse(line));
}

test('Phase 2 AI tables survive the Phase 3 migration unchanged', async () => {
  const laterTables = new Set(['jarvis_conversations', 'jarvis_messages', 'jarvis_memories', 'jarvis_memory_provenance', 'jarvis_projects',
    'jarvis_articles', 'jarvis_polling_logs', 'jarvis_sources', 'jarvis_feed', 'jarvis_feedback', 'jarvis_watchlists', 'jarvis_radar_state', 'jarvis_topic_aliases', 'jarvis_topics', 'jarvis_topic_sources', 'jarvis_topic_jobs', 'jarvis_web_search_usage', 'jarvis_briefings', 'jarvis_devices', 'jarvis_notifications', 'jarvis_notification_history', 'jarvis_proactive_state', 'jarvis_plugins', 'jarvis_plugin_connections', 'jarvis_plugin_permissions', 'jarvis_plugin_executions', 'jarvis_plugin_audit', 'jarvis_plugin_mock_items']);
  assert.deepEqual((await tables()).filter(name => !laterTables.has(name)), [
    'jarvis_budgets', 'jarvis_goals', 'jarvis_interests', 'jarvis_knex_migrations', 'jarvis_knex_migrations_lock',
    'jarvis_models', 'jarvis_preferences', 'jarvis_profiles', 'jarvis_providers', 'jarvis_sessions', 'jarvis_token_usage', 'jarvis_users',
  ]);
  const provider = await db('jarvis_providers').first();
  assert.equal(provider.key, 'mock');
  assert.equal(provider.secret_ref, null);
  assert.equal((await db('jarvis_models').first()).model_id, model.id);
});

test('HTTP streaming, idempotency, normalized usage, privacy preference and ownership', async () => {
  const one = await signup('first');
  const two = await signup('second');
  for (const path of ['/ai/config', '/ai/usage']) assert.equal((await request(path)).status, 401);
  assert.equal((await chat(undefined)).status, 401);
  const metadata = await (await request('/ai/config', { token: one.accessToken })).json();
  assert.equal(metadata.activeModel, model.id);
  assert.equal(metadata.provider.simulated, true);
  assert.ok(!JSON.stringify(metadata).includes('secret_ref'));
  const override = await request('/ai/chat', { token: one.accessToken, method: 'POST', body: {
    requestId: randomUUID(), messages: [{ role: 'user', content: prompt }], model: 'vendor/unapproved',
  } });
  assert.equal(override.status, 400);
  await request('/preferences', { token: one.accessToken, method: 'PATCH', body: { privacy: { personalization: false } } });
  const id = randomUUID();
  const reply = await chat(one.accessToken, id, [
    { role: 'user', content: 'older context' }, { role: 'assistant', content: 'old response' }, { role: 'user', content: prompt },
  ]);
  assert.equal(reply.status, 200);
  assert.match(reply.headers.get('content-type'), /application\/x-ndjson/);
  const data = await events(reply);
  assert.ok(data.some(event => event.type === 'delta'));
  const finish = data.at(-1);
  assert.equal(finish.type, 'done');
  assert.equal(finish.usage.costKind, 'estimated');
  assert.deepEqual(probe.latest.map(message => message.role), ['system', 'user']);
  assert.equal(probe.latest.at(-1).content, prompt);
  assert.equal((await chat(one.accessToken, id)).status, 409);
  const usage = await (await request('/ai/usage', { token: one.accessToken })).json();
  const foreign = await (await request('/ai/usage', { token: two.accessToken })).json();
  assert.equal(usage.windows[0].requests, 1);
  assert.equal(usage.windows[0].inputTokens, finish.usage.inputTokens);
  assert.equal(usage.windows[0].estimatedMicros, finish.usage.chargedMicros);
  assert.equal(foreign.windows[0].requests, 0);
  const otherReply = await chat(two.accessToken, id);
  assert.equal(otherReply.status, 200);
  await events(otherReply);
  const stored = await db('jarvis_token_usage').where({ user_id: one.userId }).first();
  assert.equal(stored.id.length, 36);
  assert.ok(!JSON.stringify(stored).includes(prompt));
  assert.equal(stored.status, 'completed');
});

test('budget reservation serializes peers and charges the reported settlement', async () => {
  const one = await signup('budget-first');
  const two = await signup('budget-second');
  const prior = Number((await db('jarvis_token_usage').sum({ total: 'charged_micros' }).first()).total);
  const budget = db('jarvis_budgets').where({ scope_key: 'application', period: 'monthly' });
  await budget.clone().update({ limit_micros: prior + model.maxInputTokens + model.maxOutputTokens });
  try {
    const results = await Promise.all([chat(one.accessToken), chat(two.accessToken)]);
    assert.deepEqual(results.map(response => response.status).sort(), [200, 402]);
    const denial = await results.find(response => response.status === 402).json();
    assert.equal(denial.error.code, 'AI_BUDGET_EXCEEDED');
    const completed = await events(results.find(response => response.status === 200));
    assert.equal(completed.at(-1).type, 'done');
    assert.ok(completed.at(-1).usage.chargedMicros < model.maxInputTokens + model.maxOutputTokens);
  } finally { await budget.clone().update({ limit_micros: config.ai.appMonthly }); }

  await db('jarvis_budgets').insert({ scope_key: one.userId, user_id: one.userId, period: 'daily', limit_micros: 1 });
  const reply = await chat(one.accessToken);
  assert.equal(reply.status, 402);
  const usage = await (await request('/ai/usage', { token: one.accessToken })).json();
  assert.equal(usage.windows[0].limitMicros, 1);
});

test('rate limits, input bounds, and concurrent per-user request limit', async () => {
  const user = await signup('rate');
  assert.equal((await chat(user.accessToken, randomUUID(), [{ role: 'user', content: 'x'.repeat(1100) }])).status, 400);
  const first = await Promise.all([chat(user.accessToken), chat(user.accessToken)]);
  assert.deepEqual(first.map(response => response.status).sort(), [200, 429]);
  assert.equal((await first.find(response => response.status === 429).json()).error.code, 'AI_CAPACITY');
  await events(first.find(response => response.status === 200));
  for (let index = 0; index < 4; index++) await events(await chat(user.accessToken));
  const denied = await chat(user.accessToken);
  assert.equal(denied.status, 429);
  assert.equal((await denied.json()).error.code, 'AI_RATE_LIMITED');
});

test('disconnect cancellation, timeout and invalid or ambiguous provider results hold spending', async () => {
  const user = await signup('interrupt');
  const id = randomUUID();
  const signal = new AbortController();
  const response = await chat(user.accessToken, id, undefined, signal.signal);
  const reader = response.body.getReader();
  await reader.read();
  signal.abort();
  await reader.cancel().catch(() => {});
  let row;
  for (let i = 0; i < 20; i++) {
    row = await db('jarvis_token_usage').where({ request_id: id }).first();
    if (row.status !== 'reserved') break;
    await delay(30);
  }
  assert.equal(row.status, 'cancelled');
  assert.equal(row.cost_kind, 'held');
  try {
    for (const [mode, code] of [['timeout', 'AI_TIMEOUT'], ['invalid', 'INVALID_PROVIDER_RESPONSE'], ['fault', 'PROVIDER_UNAVAILABLE']]) {
      probe.mode = mode;
      const requestId = randomUUID();
      const replies = await events(await chat(user.accessToken, requestId));
      assert.equal(replies.at(-1).error.code, code);
      assert.ok(!JSON.stringify(replies).includes('FixtureSecret'));
      const failed = await db('jarvis_token_usage').where({ request_id: requestId }).first();
      assert.equal(failed.cost_kind, 'held');
      assert.equal(failed.reserved_micros, failed.charged_micros);
    }
  } finally { probe.mode = 'normal'; }
});

test('structured completion uses the same ledger and missing credential fails before reserve', async () => {
  const user = await signup('structured');
  const completion = await app.get(BrainService).complete({
    userId: user.userId, requestId: randomUUID(), purpose: 'assistant_chat',
    messages: [{ role: 'user', content: 'summarize' }],
    structured: { name: 'summary', schema: { type: 'object' }, validate: value => typeof value.summary === 'string' },
  }, new AbortController().signal);
  assert.equal(completion.structured.summary, 'A little clarity');
  const hub = new BrainService(db, readConfig({
    ...env, JARVIS_AI_MODE: 'inferhub',
    JARVIS_AI_MODELS_JSON: JSON.stringify([{ ...model, id: 'vendor/approved' }]),
    JARVIS_AI_ROUTES_JSON: '{"assistant_chat":"vendor/approved"}',
  }), null);
  assert.equal(hub.metadata().available, false);
  await assert.rejects(hub.complete({
    userId: user.userId, requestId: randomUUID(), purpose: 'assistant_chat', messages: [{ role: 'user', content: prompt }],
  }, new AbortController().signal), { code: 'PROVIDER_UNAVAILABLE' });
  assert.equal((await db('jarvis_token_usage').where({ user_id: user.userId })).length, 1);
});

test('confirmed provider cost reconciles independently of estimates and records cached tokens', async () => {
  const user = await signup('confirmed');
  probe.mode = 'confirmed';
  try {
    const result = await events(await chat(user.accessToken));
    const total = result.at(-1).usage;
    assert.equal(total.costKind, 'confirmed');
    assert.equal(total.chargedMicros, 7);
    assert.equal(total.cachedTokens, 5);
    const usage = await (await request('/ai/usage', { token: user.accessToken })).json();
    assert.equal(usage.windows[0].confirmedMicros, 7);
    assert.equal(usage.windows[0].estimatedMicros, 0);
    assert.equal(usage.windows[0].cachedTokens, 5);
  } finally { probe.mode = 'normal'; }
});
