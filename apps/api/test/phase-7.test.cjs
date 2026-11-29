const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { randomBytes, randomUUID } = require('node:crypto');
const { mkdtempSync, readFileSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { before, after, test } = require('node:test');
const { setTimeout: delay } = require('node:timers/promises');
const knex = require('knex');
const { createApp } = require('../dist/app');
const { readConfig } = require('../dist/config');
const { decodeRecording } = require('../dist/voice/audio');
const { MockProvider } = require('../dist/ai/providers');

const local = require('../knexfile.cjs');
const migration = '202611290009_phase_7_voice.cjs';
const schemaName = 'jarvis_voice_test_' + randomBytes(6).toString('hex');
const model = { id: 'mock/voice', name: 'Voice fixture', enabled: true, streaming: true, structuredOutput: true,
  maxInputTokens: 4096, maxOutputTokens: 256, timeoutMs: 3000, inputMicrosPerMillion: 0, outputMicrosPerMillion: 0 };
const env = {
  JARVIS_JWT_SECRET: randomBytes(32).toString('hex'), JARVIS_STT_MODE: 'mock', JARVIS_STT_USER_TURNS_PER_MINUTE: '20',
  JARVIS_AI_MODE: 'mock', JARVIS_AI_MODELS_JSON: JSON.stringify([model]), JARVIS_AI_ROUTES_JSON: JSON.stringify({ assistant_chat: model.id }),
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
const speechCalls = [];
const speechSecret = 'isolated-voice-transport-only';
let upstream = 'success';
const controlled = async (url, options) => {
  speechCalls.push({ url, options });
  if (upstream === 'lost') throw errorFixture();
  if (upstream === 'invalid') return Response.json({ text: 'x'.repeat(70000) });
  if (upstream === 'hold') {
    await delay(15000, undefined, { signal: options.signal });
  }
  return Response.json({ text: 'Transkripsi dari fixture HTTP.', languages: [{ code: 'id' }] });
};

function errorFixture() { return new Error('synthetic connection closed after dispatch'); }

let admin, db, app, paidApp, base, paid, owner, stranger;
const headersFor = user => user ? { Authorization: 'Bearer ' + user.accessToken } : {};

async function request(path, user, method = 'GET', body, expected = 200, origin = base) {
  const response = await fetch(origin + path, {
    method, headers: { ...headersFor(user), ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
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

function tone(seconds = 1, power = 5000) {
  const pcm = Buffer.alloc(seconds * 32000);
  for (let i = 0; i < pcm.length / 2; i++) pcm.writeInt16LE(Math.round(power * Math.sin(i / 16000 * 440 * 2 * Math.PI)), i * 2);
  const header = Buffer.from('524946460000000057415645666d74201000000001000100803e0000007d0000020010006461746100000000', 'hex');
  header.writeUInt32LE(36 + pcm.length, 4);
  header.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([header, pcm]);
}

const upload = (user, id = randomUUID(), bytes = tone(), mime = 'audio/wav', origin = base, signal) =>
  fetch(origin + '/voice/transcriptions/' + id, { method: 'POST', body: bytes, signal,
    headers: { ...headersFor(user), 'Content-Type': mime } });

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
  paidApp = await createApp(db, readConfig({ ...env, JARVIS_STT_MODE: 'openai', JARVIS_STT_OPENAI_KEY: speechSecret,
    JARVIS_STT_TIMEOUT_MS: '2000', JARVIS_STT_USER_DAILY_MICROS: '450' }), true, textFixture, controlled);
  await paidApp.listen(0, '127.0.0.1');
  paid = await paidApp.getUrl();
  owner = await signup('voice-owner', 'Bahasa Indonesia');
  stranger = await signup('voice-stranger');
});

after(async () => {
  try {
    await Promise.all([app?.close(), paidApp?.close()]);
    if (await db?.schema.hasTable('jarvis_speech_usage')) {
      const messages = await db('jarvis_messages').count('id').first();
      assert.deepEqual((await db.migrate.down({ name: migration }))[1], [migration]);
      assert.equal(await db.schema.hasTable('jarvis_speech_usage'), false);
      assert.deepEqual(await db('jarvis_messages').count('id').first(), messages);
      assert.ok(await db.schema.hasTable('jarvis_plugins'));
      assert.ok((await db.migrate.latest())[1].includes(migration));
    }
  } finally {
    await db?.destroy();
    await admin?.raw('drop schema if exists ?? cascade', [schemaName]);
    await admin?.destroy();
  }
});

test('validates configuration, session, content format, actual duration, silence and upload size', async () => {
  assert.equal(readConfig({ JARVIS_JWT_SECRET: env.JARVIS_JWT_SECRET }).voice.mode, 'disabled');
  assert.throws(() => readConfig({ ...env, JARVIS_STT_MODE: 'openai' }), /JARVIS_STT_OPENAI_KEY/u);
  assert.equal((await upload(null)).status, 401);
  assert.equal((await upload(owner, 'undefined')).status, 400);
  assert.equal((await upload(owner, randomUUID(), tone(), 'image/png')).status, 415);
  assert.equal((await upload(owner, randomUUID(), Buffer.from('not really a recording'))).status, 422);
  assert.equal((await upload(owner, randomUUID(), tone(1, 0))).status, 422);
  assert.equal((await upload(owner, randomUUID(), tone(61))).status, 422);
  assert.equal((await upload(owner, randomUUID(), Buffer.alloc(2097153))).status, 413);
  const dir = mkdtempSync(join(tmpdir(), 'jarvis-test-audio-'));
  try {
    const file = join(dir, 'test.m4a');
    execFileSync('ffmpeg', ['-v', 'error', '-f', 'wav', '-i', 'pipe:0', '-c:a', 'aac', file], { input: tone() });
    const decoded = await decodeRecording(readFileSync(file), 'mov', new AbortController().signal);
    assert.ok(decoded.durationMs >= 950 && decoded.durationMs < 1200);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('returns explicit Indonesian and English fixture transcripts with per-owner idempotency and no transcript storage', async () => {
  const status = await request('/voice/status', owner);
  assert.deepEqual(status, { mode: 'mock', enabled: true, consentRequired: false, maxSeconds: 60, maxBytes: 2097152 });
  const key = randomUUID();
  const indonesian = await upload(owner, key);
  assert.equal(indonesian.status, 200);
  assert.deepEqual(await indonesian.json(), { transcription: 'Apa yang bisa saya pelajari hari ini?', language: 'id', simulated: true });
  assert.equal((await upload(owner, key)).status, 409);
  const english = await upload(stranger, key);
  assert.equal(english.status, 200);
  assert.deepEqual(await english.json(), { transcription: 'What can I learn today?', language: 'en', simulated: true });
  const ledger = await db('jarvis_speech_usage').where({ request_id: key });
  assert.equal(ledger.length, 2);
  for (const row of ledger) {
    assert.equal(row.status, 'completed');
    assert.equal(row.reserved_micros, 0);
    assert.equal(row.simulated, true);
    assert.equal(row.duration_ms, 1000);
    assert.equal(JSON.stringify(row).includes('pelajari'), false);
  }
  assert.equal(speechCalls.length, 0);
  await request('/preferences', owner, 'PATCH', { voice: { enabled: false } });
  assert.equal((await upload(owner)).status, 403);
  await request('/preferences', owner, 'PATCH', { voice: { enabled: true, transcript: true, rate: 1.15 } });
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

test('enforces explicit external consent, bounded paid ledger, ambiguous outcomes and no automatic replay', async () => {
  const requestId = randomUUID();
  assert.equal((await request('/voice/status', owner, 'GET', undefined, 200, paid)).consentRequired, true);
  assert.equal((await upload(owner, requestId, tone(), 'audio/wav', paid)).status, 403);
  assert.equal(speechCalls.length, 0);
  await request('/preferences', owner, 'PATCH', { voice: { externalConsent: true } });
  const result = await upload(owner, requestId, tone(), 'audio/wav', paid);
  assert.equal(result.status, 200);
  assert.deepEqual(await result.json(), { transcription: 'Transkripsi dari fixture HTTP.', language: 'id', simulated: false });
  const call = speechCalls[0];
  assert.equal(call.url, 'https://api.openai.com/v1/audio/transcriptions');
  assert.equal(call.options.redirect, 'error');
  assert.deepEqual([...call.options.body.keys()], ['model', 'response_format', 'chunking_strategy', 'languages[]', 'file']);
  assert.equal(call.options.body.get('languages[]'), 'id');
  assert.equal(call.options.body.get('file').type, 'audio/wav');
  upstream = 'lost';
  const lost = randomUUID();
  assert.equal((await upload(owner, lost, tone(), 'audio/wav', paid)).status, 503);
  assert.equal((await upload(owner, lost, tone(), 'audio/wav', paid)).status, 409);
  const ambiguous = await db('jarvis_speech_usage').where({ user_id: owner.userId, request_id: lost }).first();
  assert.equal(ambiguous.status, 'ambiguous');
  assert.equal(ambiguous.estimated_micros, null);
  assert.equal(ambiguous.reserved_micros, 150);
  upstream = 'invalid';
  assert.equal((await upload(owner, randomUUID(), tone(), 'audio/wav', paid)).status, 503);
  const over = await upload(owner, randomUUID(), tone(), 'audio/wav', paid);
  assert.equal(over.status, 429);
  assert.equal((await over.json()).error.code, 'VOICE_BUDGET');
  assert.equal(speechCalls.length, 3);
});

test('cancels transcribing on disconnect and enforces one in-flight speech turn per account', async () => {
  await request('/preferences', stranger, 'PATCH', { voice: { language: 'auto', externalConsent: true } });
  upstream = 'hold';
  const cancel = new AbortController();
  const id = randomUUID();
  const running = upload(stranger, id, tone(), 'audio/wav', paid, cancel.signal);
  const interrupted = assert.rejects(running, error => error.name === 'AbortError');
  for (let attempt = 0; speechCalls.length < 4 && attempt < 30; attempt++) await delay(50);
  assert.equal(speechCalls.length, 4);
  assert.equal(speechCalls.at(-1).options.body.has('languages[]'), false);
  assert.equal((await upload(stranger, randomUUID(), tone(), 'audio/wav', base)).status, 429);
  cancel.abort();
  await interrupted;
  let row;
  for (let attempt = 0; attempt < 30; attempt++) {
    row = await db('jarvis_speech_usage').where({ user_id: stranger.userId, request_id: id }).first();
    if (row?.status === 'ambiguous') break;
    await delay(50);
  }
  assert.equal(row.status, 'ambiguous');
  assert.equal(row.reserved_micros, 150);
  assert.equal(speechCalls.at(-1).options.signal.aborted, true);
});

test('enforces per-account and app-wide rolling speech rates across distinct users', async () => {
  await db('jarvis_speech_usage').update({ started_at: new Date(Date.now() - 120000) });
  const extra = await signup('voice-rate-check');
  const rateApp = await createApp(db, readConfig({ ...env, JARVIS_STT_USER_TURNS_PER_MINUTE: '1',
    JARVIS_STT_APP_TURNS_PER_MINUTE: '2' }), true);
  try {
    await rateApp.listen(0, '127.0.0.1');
    const origin = await rateApp.getUrl();
    const send = user => upload(user, randomUUID(), tone(), 'audio/wav', origin);
    assert.equal((await send(owner)).status, 200);
    const account = await send(owner);
    assert.equal(account.status, 429);
    assert.equal((await account.json()).error.code, 'VOICE_RATE');
    assert.equal((await send(stranger)).status, 200);
    const appLimit = await send(extra);
    assert.equal(appLimit.status, 429);
    assert.equal((await appLimit.json()).error.code, 'VOICE_RATE');
  } finally { await rateApp.close(); }
});
