const assert = require('node:assert/strict');
const { randomBytes, randomUUID } = require('node:crypto');
const { before, after, test } = require('node:test');
const knex = require('knex');
const { createApp } = require('../dist/app');
const { readConfig } = require('../dist/config');
const { MockProvider } = require('../dist/ai/providers');

const local = require('../knexfile.cjs');
const migration = '202611290010_retire_speech_usage.cjs';
const schemaName = 'jarvis_voice_test_' + randomBytes(6).toString('hex');
const model = { id: 'mock/voice', name: 'Voice fixture', enabled: true, streaming: true, structuredOutput: true,
  maxInputTokens: 4096, maxOutputTokens: 256, timeoutMs: 3000, inputMicrosPerMillion: 0, outputMicrosPerMillion: 0 };
const env = {
  JARVIS_JWT_SECRET: randomBytes(32).toString('hex'), JARVIS_AI_MODE: 'mock',
  JARVIS_AI_MODELS_JSON: JSON.stringify([model]), JARVIS_AI_ROUTES_JSON: JSON.stringify({ assistant_chat: model.id }),
  JARVIS_LAPSE_MODE: 'mock', JARVIS_LAPSE_MOCK_WRITES: 'true', JARVIS_PLUGIN_KEY: randomBytes(32).toString('hex'),
};

class TextFixture extends MockProvider {
  messages = [];
  async *stream(input, signal) {
    this.messages.push(input.messages);
    yield* super.stream(input, signal);
  }
}

const textFixture = new TextFixture(0);
let admin, db, app, base, owner, stranger;

async function request(path, user, method = 'GET', body, expected = 200) {
  const response = await fetch(base + path, {
    method,
    headers: { ...(user ? { Authorization: 'Bearer ' + user.accessToken } : {}),
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const raw = await response.text();
  const result = response.headers.get('content-type')?.includes('ndjson') ? raw.trim().split('\n').map(JSON.parse) : raw ? JSON.parse(raw) : null;
  assert.equal(response.status, expected, JSON.stringify(result));
  return result;
}

async function signup(name, language = 'English') {
  const user = await request('/auth/register', null, 'POST', { email: name + '@example.test',
    password: 'synthetic-local-only', displayName: 'Voice fixture' }, 201);
  await request('/profile/onboarding', user, 'POST', { displayName: 'Voice fixture', language, timezone: 'Asia/Jakarta', interests: [], goals: [] });
  return user;
}

before(async () => {
  assert.equal(local.connection.host, '127.0.0.1');
  assert.equal(local.connection.database, 'jarvis_dev');
  admin = knex(local);
  await admin.raw('create schema ??', [schemaName]);
  db = knex({ ...local, searchPath: [schemaName], migrations: { ...local.migrations, schemaName } });
  assert.ok((await db.migrate.latest())[1].includes(migration));
  app = await createApp(db, readConfig(env), true, textFixture);
  await app.listen(0, '127.0.0.1');
  base = await app.getUrl();
  owner = await signup('voice-owner', 'Bahasa Indonesia');
  stranger = await signup('voice-stranger');
});

after(async () => {
  try {
    await app?.close();
    await db?.destroy();
  } finally {
    await admin?.raw('drop schema if exists ?? cascade', [schemaName]);
    await admin?.destroy();
  }
});

test('uses normal Assistant, context and text ledger with voice history, no duplicate inference and no tool writes', async () => {
  const named = 'I am interested in urban photography and architecture.';
  await request('/memories', owner, 'POST', { kind: 'preference', content: named }, 201);
  const chat = await request('/conversations', owner, 'POST', { channel: 'voice' }, 201);
  assert.equal(chat.channel, 'voice');
  const input = { conversationId: chat.id, requestId: randomUUID(), message: 'Tell me about urban photography.' };
  const result = await request('/ai/chat', owner, 'POST', input);
  assert.ok(result.some(event => event.type === 'context' && event.sources.includes('memory')));
  assert.ok(result.some(event => event.type === 'delta'));
  assert.equal(result.at(-1).type, 'done');
  await request('/ai/chat', owner, 'POST', input, 409);
  assert.equal(textFixture.messages.length, 1);
  const saved = await request('/conversations/' + chat.id, owner);
  assert.equal(saved.turns[0].prompt, input.message);
  assert.equal(saved.turns[0].channel, 'voice');
  assert.equal(saved.turns[0].status, 'completed');
  assert.equal((await request('/conversations?channel=voice', owner)).items[0].id, chat.id);
  await request('/conversations/' + chat.id, stranger, 'GET', undefined, 404);
  await request('/plugins/lapse/connect', owner, 'POST', { mode: 'mock' });
  await request('/plugins/lapse/permissions/' + encodeURIComponent('items:create'), owner, 'PATCH', { granted: true });
  await request('/plugins/lapse/permissions/' + encodeURIComponent('items:read'), owner, 'PATCH', { granted: true });
  const read = await request('/ai/chat', owner, 'POST', { ...input, requestId: randomUUID(), message: 'Show Lapse items.' });
  assert.ok(read.some(event => event.type === 'tool' && event.activity.mode === 'mock'));
  const write = await request('/ai/chat', owner, 'POST', { ...input, requestId: randomUUID(),
    message: 'Create expiration item "Test secret" on 2027-01-15 in category 1' });
  assert.equal(write.some(event => event.type === 'tool'), false);
  assert.equal((await db('jarvis_plugin_executions').where({ user_id: owner.userId, tool: 'lapse.items.create' })).length, 0);
  assert.equal(textFixture.messages.length, 1);
});


test('uses existing preferences and leaves the retired voice endpoints unavailable', async () => {
  assert.equal((await request('/preferences', owner)).voice.autoPlayback, true);
  await db('jarvis_preferences').where({ user_id: owner.userId }).update({ voice: { externalConsent: true, language: 'auto' } });
  const updated = await request('/preferences', owner, 'PATCH', { voice: { autoPlayback: false, autoSubmit: true, continuous: true, rate: 1.15 } });
  assert.equal(updated.voice.language, 'auto');
  assert.equal(updated.voice.autoPlayback, false);
  assert.equal(updated.voice.autoSubmit, true);
  assert.equal(updated.voice.continuous, true);
  assert.equal(updated.voice.rate, 1.15);
  assert.equal((await db('jarvis_preferences').where({ user_id: owner.userId }).first('voice')).voice.externalConsent, true);
  assert.equal((await request('/preferences', stranger)).voice.autoSubmit, false);
  await request('/voice/status', owner, 'GET', undefined, 404);
  await request('/voice/transcriptions/' + randomUUID(), owner, 'POST', { text: 'stale client' }, 404);
});

test('retires empty accounting and preserves populated historical records across rollback', async () => {
  assert.equal(await db.schema.hasTable('jarvis_speech_usage'), false);
  assert.equal(await db.schema.hasTable('jarvis_legacy_speech_usage'), false);
  assert.deepEqual((await db.migrate.down({ name: migration }))[1], [migration]);
  const requestId = randomUUID();
  const now = new Date();
  const row = { user_id: owner.userId, request_id: requestId, provider: 'openai', model: 'legacy',
    simulated: false, duration_ms: 1000, reserved_micros: 150, status: 'ambiguous', started_at: now, deadline_at: now };
  await db('jarvis_speech_usage').insert(row);
  assert.ok((await db.migrate.latest())[1].includes(migration));
  assert.equal(await db.schema.hasTable('jarvis_speech_usage'), false);
  assert.equal((await db('jarvis_legacy_speech_usage').where({ request_id: requestId }).first()).reserved_micros, 150);
  assert.ok(await db.schema.hasTable('jarvis_messages'));
  assert.deepEqual((await db.migrate.down({ name: migration }))[1], [migration]);
  assert.equal((await db('jarvis_speech_usage').where({ request_id: requestId }).first()).status, 'ambiguous');
  assert.ok((await db.migrate.latest())[1].includes(migration));
});
