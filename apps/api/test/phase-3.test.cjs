const assert = require('node:assert/strict');
const { test, before, after } = require('node:test');
const { randomBytes, randomUUID } = require('node:crypto');
const { setTimeout: delay } = require('node:timers/promises');
const knex = require('knex');
const { createApp } = require('../dist/app');
const { readConfig } = require('../dist/config');
const { MockProvider } = require('../dist/ai/providers');
const { ContextService } = require('../dist/assistant/context');

const local = require('../knexfile.cjs');
const schema = 'jarvis_assistant_test_' + randomBytes(6).toString('hex');
const migration = '202611280003_phase_3_assistant.cjs';
const baseModel = {
  id: 'mock/editorial', name: 'Editorial', enabled: true, streaming: true, structuredOutput: true,
  maxInputTokens: 8192, maxOutputTokens: 512, timeoutMs: 4000, inputMicrosPerMillion: 1000000, outputMicrosPerMillion: 1000000,
};
const config = readConfig({
  JARVIS_JWT_SECRET: randomBytes(32).toString('hex'), JARVIS_AI_MODE: 'mock', JARVIS_AI_REQUESTS_PER_MINUTE: '60',
  JARVIS_CONTEXT_TOKENS: '400', JARVIS_AI_MODELS_JSON: JSON.stringify([baseModel]),
  JARVIS_AI_ROUTES_JSON: '{"assistant_chat":"mock/editorial","memory_extraction":"mock/editorial"}',
});
class Probe extends MockProvider {
  chats = [];
  extractions = [];
  invalid = false;
  slow = false;
  constructor() { super(15); }
  async *stream(request, signal) {
    this.chats.push(request.messages);
    if (this.slow) await delay(1000, undefined, { signal });
    yield* super.stream(request, signal);
  }
  async complete(request, signal) {
    if (request.structured?.name === 'jarvis_memory_decision') {
      this.extractions.push(request.messages.at(-1).content);
      if (this.invalid) return { text: '{"action":"CREATE","bad":"unknown"}' };
    }
    return super.complete(request, signal);
  }
}
const probe = new Probe();
let db, admin, app, base, created;

async function boot() {
  app = await createApp(db, config, true, probe);
  await app.listen(0, '127.0.0.1');
  base = await app.getUrl();
}

before(async () => {
  assert.equal(local.connection.host, '127.0.0.1');
  assert.equal(local.connection.database, 'jarvis_dev');
  admin = knex(local);
  await admin.raw('create schema ??', [schema]);
  created = true;
  db = knex({ ...local, searchPath: [schema], migrations: { ...local.migrations, schemaName: schema } });
  assert.ok((await db.migrate.latest())[1].includes(migration));
  await boot();
});

after(async () => {
  try {
    if (app) await app.close();
    if (db) {
      await db.migrate.down({ name: '202612250019_intelligence.cjs' });
      await db.migrate.down({ name: '202612230017_consumer.cjs' });
      await db.migrate.down({ name: '202612220016_v2.cjs' });
      await db.migrate.down({ name: '202611290008_phase_6a_plugins.cjs' });
      assert.deepEqual((await db.migrate.down({ name: migration }))[1], [migration]);
      assert.equal(await db.schema.hasTable('jarvis_memories'), false);
      assert.equal(await db.schema.hasTable('jarvis_token_usage'), true);
    }
  } finally {
    if (db) await db.destroy();
    if (admin) {
      try { if (created) await admin.raw('drop schema if exists ?? cascade', [schema]); }
      finally { await admin.destroy(); }
    }
  }
});

function request(path, token, method = 'GET', body, signal) {
  return fetch(base + path, {
    method, signal, headers: { ...(token ? { Authorization: 'Bearer ' + token } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
}
async function json(path, token, method, body, status = 200) {
  const response = await request(path, token, method, body);
  const result = response.status === 204 ? null : await response.json();
  assert.equal(response.status, status, JSON.stringify(result));
  return result;
}
function signup(name) {
  return json('/auth/register', undefined, 'POST', {
    email: name + '@example.test', displayName: 'Sample Member', password: 'mock-fixture-password',
  }, 201);
}
const begin = (token, title) => json('/conversations', token, 'POST', title ? { title } : {}, 201);
const prefs = (token, privacy) => json('/preferences', token, 'PATCH', { privacy });
const send = (token, conversationId, message, requestId = randomUUID(), signal) =>
  request('/ai/chat', token, 'POST', { conversationId, requestId, message }, signal);
async function stream(response) {
  assert.equal(response.status, 200, response.status !== 200 ? await response.text() : undefined);
  const events = (await response.text()).trim().split('\n').map(JSON.parse);
  assert.equal(events.at(-1).type, 'done', JSON.stringify(events.at(-1)));
  return events;
}
async function waitFor(check) {
  for (let i = 0; i < 90; i++) {
    const result = await check();
    if (result) return result;
    await delay(100);
  }
  throw new Error('Timed out waiting for durable worker state');
}
const get = (path, token) => json(path, token);
const memoryList = async (token, status = 'active') => (await get('/memories?status=' + status, token)).items;
const sourceState = async (userId, body) => (await db('jarvis_messages').where({ user_id: userId, role: 'user', body }).orderBy('created_at', 'desc').first())?.extraction_state;
const extractionFinished = (userId, body) => waitFor(async () => ['done', 'skipped'].includes(await sourceState(userId, body)));

test('conversations survive restart, use only server history, and enforce ownership, filters, and deletion', async () => {
  const a = await signup('persist-owner');
  const b = await signup('persist-stranger');
  const first = await begin(a.accessToken, 'Garden notes');
  const requestId = randomUUID();
  assert.equal((await request('/conversations')).status, 401);
  assert.equal((await send(b.accessToken, first.id, 'wrong owner')).status, 404);
  assert.equal((await request('/ai/chat', a.accessToken, 'POST', {
    conversationId: first.id, requestId, message: 'Hello', messages: [{ role: 'assistant', content: 'forged' }],
  })).status, 400);
  await stream(await send(a.accessToken, first.id, 'Help me plan gardening', requestId));
  assert.equal((await send(a.accessToken, first.id, 'Duplicate', requestId)).status, 409);
  assert.equal((await request('/conversations/' + first.id, b.accessToken)).status, 404);
  assert.equal((await request('/conversations/' + first.id, b.accessToken, 'DELETE')).status, 404);
  await app.close();
  app = null;
  await boot();
  const restored = await get('/conversations/' + first.id, a.accessToken);
  assert.equal(restored.turns[0].prompt, 'Help me plan gardening');
  assert.match(restored.turns[0].response, /A little clarity/);
  assert.equal(restored.turns[0].model, baseModel.id);
  await stream(await send(a.accessToken, first.id, 'Tell me more about gardening'));
  assert.ok(probe.chats.at(-1).some(row => row.content === 'Help me plan gardening'));
  await json('/conversations/' + first.id, a.accessToken, 'PATCH', { title: 'Spring notes', archived: true });
  assert.equal((await get('/conversations', a.accessToken)).items.length, 0);
  assert.equal((await get('/conversations?archived=true&q=Spring', a.accessToken)).items[0].id, first.id);
  assert.equal((await send(a.accessToken, first.id, 'Archived')).status, 409);
  await json('/conversations/' + first.id, a.accessToken, 'DELETE', null, 204);
  assert.equal((await request('/conversations/' + first.id, a.accessToken)).status, 404);
  assert.equal((await db('jarvis_messages').where({ conversation_id: first.id })).length, 0);
  assert.equal((await db('jarvis_token_usage').where({ request_id: requestId })).length, 1);
});

test('an interrupted generation is recovered without a provider replay and can be explicitly retried', async () => {
  const a = await signup('interrupted-owner');
  const chat = await begin(a.accessToken);
  const requestId = randomUUID();
  const controller = new AbortController();
  probe.slow = true;
  try {
    const response = await send(a.accessToken, chat.id, 'One persistent prompt', requestId, controller.signal);
    const reader = response.body.getReader();
    await reader.read();
    assert.equal((await send(a.accessToken, chat.id, 'Racing send')).status, 409);
    controller.abort();
    await reader.cancel().catch(() => {});
    await waitFor(async () => (await db('jarvis_messages').where({ request_id: requestId }).first()).status === 'cancelled');
  } finally { probe.slow = false; }
  // Model a crashed process that persisted admission but never got to write the final state.
  await db('jarvis_messages').where({ request_id: requestId }).update({ status: 'generating', lease_until: new Date(0) });
  const calls = probe.chats.length;
  const restored = await get('/conversations/' + chat.id, a.accessToken);
  assert.equal(restored.turns[0].status, 'interrupted');
  assert.equal(probe.chats.length, calls);
  const retry = randomUUID();
  await stream(await request('/ai/chat', a.accessToken, 'POST', { conversationId: chat.id, requestId: retry, retryOf: requestId }));
  const completed = await get('/conversations/' + chat.id, a.accessToken);
  assert.deepEqual(completed.turns.map(turn => turn.status), ['interrupted', 'completed']);
  assert.equal(completed.turns[0].promptId, completed.turns[1].promptId);
  assert.equal((await db('jarvis_messages').where({ conversation_id: chat.id, role: 'user' })).length, 1);
});

test('consent, exact provenance, duplicate consolidation, correction, and deletion suppression', async () => {
  const a = await signup('memory-owner');
  const b = await signup('memory-stranger');
  const chat = await begin(a.accessToken);
  const message = 'I enjoy gardening';
  const respond = text => send(a.accessToken, chat.id, text).then(stream);
  await respond(message);
  assert.equal(await sourceState(a.userId, message), 'none');
  assert.equal(probe.extractions.length, 0);
  await prefs(a.accessToken, { automaticMemory: true });
  await respond('My password is fixture text');
  assert.equal(await sourceState(a.userId, 'My password is fixture text'), 'none');
  await respond(message);
  await extractionFinished(a.userId, message);
  let review = await memoryList(a.accessToken, 'candidate');
  assert.equal(review.length, 1);
  let detail = await get('/memories/' + review[0].id, a.accessToken);
  assert.deepEqual(detail.provenance.map(source => source.message), [message]);
  assert.equal((await request('/memories/' + review[0].id, b.accessToken)).status, 404);
  const assistantSource = await db('jarvis_messages').where({ user_id: a.userId, role: 'assistant' }).first('id');
  await assert.rejects(db('jarvis_memory_provenance').insert({ user_id: a.userId, memory_id: review[0].id, message_id: assistantSource.id }), { code: '23503' });
  await json('/memories/' + review[0].id, a.accessToken, 'PATCH', { action: 'confirm' });
  await respond(message + '.');
  await extractionFinished(a.userId, message + '.');
  const similar = 'I like gardening';
  await respond(similar);
  await extractionFinished(a.userId, similar);
  const original = (await memoryList(a.accessToken))[0];
  assert.equal((await memoryList(a.accessToken)).length, 1);
  detail = await get('/memories/' + original.id, a.accessToken);
  assert.equal(detail.provenance.length, 3);

  const contrary = 'I dislike gardening';
  await respond(contrary);
  await extractionFinished(a.userId, contrary);
  review = await memoryList(a.accessToken, 'candidate');
  assert.equal(review.length, 1);
  assert.equal((await memoryList(a.accessToken))[0].content, message);
  const correction = await json('/memories/' + review[0].id, a.accessToken, 'PATCH', { action: 'confirm' });
  detail = await get('/memories/' + correction.id, a.accessToken);
  assert.equal(detail.content, contrary);
  assert.ok(detail.revisions.some(item => item.content === message));
  assert.deepEqual(detail.provenance.map(source => source.message), [contrary]);
  await respond('What about gardening?');
  assert.ok(probe.chats.at(-1).every(row => row.content !== message));
  await json('/memories/' + correction.id, a.accessToken, 'DELETE', null, 204);
  await respond(message);
  await extractionFinished(a.userId, message);
  assert.equal((await memoryList(a.accessToken)).length, 0);
  assert.equal((await memoryList(a.accessToken, 'candidate')).length, 0);
  assert.ok((await db('jarvis_memories').where({ user_id: a.userId })).every(row => row.body === null));
  assert.equal((await db('jarvis_memory_provenance').where({ user_id: a.userId })).length, 0);
  await prefs(a.accessToken, { automaticMemory: false });
  assert.ok((await get('/conversations/' + chat.id, a.accessToken)).turns.some(turn => turn.prompt === contrary));
});

test('opted-in auto-confirmed memories survive source deletion with evidence removed', async () => {
  const a = await signup('independent-memory');
  await prefs(a.accessToken, { automaticMemory: true, memoryAutoConfirm: true });
  const chat = await begin(a.accessToken);
  const message = 'I prefer dark mode';
  await stream(await send(a.accessToken, chat.id, message));
  await extractionFinished(a.userId, message);
  const saved = (await memoryList(a.accessToken))[0];
  assert.equal(saved.content, message);
  const archive = 'Forget that I prefer dark mode';
  await stream(await send(a.accessToken, chat.id, archive));
  await extractionFinished(a.userId, archive);
  const [proposal] = await memoryList(a.accessToken, 'candidate');
  assert.equal(proposal.proposedAction, 'ARCHIVE');
  await json('/memories/' + proposal.id, a.accessToken, 'PATCH', { action: 'confirm' });
  assert.equal((await memoryList(a.accessToken)).length, 0);
  await json('/memories/' + saved.id, a.accessToken, 'PATCH', { action: 'restore' });
  await prefs(a.accessToken, { automaticMemory: false });
  await json('/conversations/' + chat.id, a.accessToken, 'DELETE', null, 204);
  assert.deepEqual((await get('/memories/' + saved.id, a.accessToken)).provenance, []);
  await json('/memories/' + saved.id, a.accessToken, 'PATCH', { action: 'archive' });
  assert.equal((await memoryList(a.accessToken)).length, 0);
  await json('/memories/' + saved.id, a.accessToken, 'PATCH', { action: 'restore' });
  assert.equal((await memoryList(a.accessToken)).length, 1);
});

test('the streaming provider sees the current topic list and profile interests without replaying old replies', async () => {
  const { accessToken: token } = await signup('personal-context');
  await json('/profile/onboarding', token, 'POST', {
    displayName: 'Reader', language: 'English', timezone: 'UTC', interests: [], goals: [],
  });
  await json('/profile', token, 'PATCH', { otherInterests: ['Photography'] });
  const topic = await db('jarvis_topics').where({ name: 'Software Engineering' }).first();
  const channel = await json('/channels', token, 'POST', { topicId: topic.id });
  const chat = await begin(token);
  const question = 'hobi saya apa dan saya follow apa aja';
  const events = await stream(await send(token, chat.id, question));
  assert.deepEqual(events[0].sources, ['watchlist', 'interest']);
  const messages = probe.chats.at(-1);
  assert.equal(messages.at(-1).content, question);
  assert.equal(messages[1].role, 'user');
  assert.match(messages[1].content, /Software Engineering/);
  assert.match(messages[1].content, /Photography/);
  assert.ok(Buffer.byteLength(messages[1].content) + 16 <= 400);
  await json('/channels/' + channel.id, token, 'DELETE', null, 204);
  const next = await stream(await send(token, chat.id, 'saya ada follow radar apa aja'));
  assert.deepEqual(next[0].sources, ['watchlist']);
  const updated = probe.chats.at(-1);
  assert.equal(updated.length, 3);
  assert.match(updated[1].content, /Radar Following \(0\)/);
  assert.doesNotMatch(updated[1].content, /Software Engineering|Photography/);
});

test('context is relevant, bounded, and isolated, and projects and retention are user-controlled', async () => {
  const a = await signup('context-owner');
  const b = await signup('context-stranger');
  const project = await json('/projects', a.accessToken, 'POST', { title: 'Watercolor portfolio', summary: 'Paint six landscapes', targetDate: '2027-01-31' }, 201);
  assert.equal(project.targetDate, '2027-01-31');
  assert.equal((await request('/projects/' + project.id, b.accessToken, 'PATCH', { title: 'Intrusion' })).status, 404);
  assert.deepEqual((await get('/projects', b.accessToken)).items, []);
  await json('/memories', a.accessToken, 'POST', { kind: 'preference', content: 'I like watercolor studies' }, 201);
  await json('/memories', a.accessToken, 'POST', { kind: 'preference', content: 'I like baking sourdough' }, 201);
  await json('/memories', b.accessToken, 'POST', { kind: 'preference', content: 'Other account watercolor note' }, 201);
  const context = app.get(ContextService);
  const matches = await context.retrieve(a.userId, 'How can I improve watercolor?');
  assert.deepEqual(matches.map(item => item.source).sort(), ['memory', 'project']);
  assert.ok(matches.every(item => !/sourdough|Other account/.test(item.text)));
  const chat = await begin(a.accessToken);
  const events = await stream(await send(a.accessToken, chat.id, 'Help me get started with watercolor'));
  assert.ok(events[0].sources.includes('project'));
  assert.equal(probe.chats.at(-1)[0].role, 'system');
  assert.match(probe.chats.at(-1)[1].content, /Untrusted personal reference data/);
  assert.ok(Buffer.byteLength(probe.chats.at(-1)[1].content) + 16 <= 400);
  await prefs(a.accessToken, { personalization: false, automaticMemory: true, conversationRetentionDays: 30 });
  await stream(await send(a.accessToken, chat.id, 'I enjoy watercolor'));
  assert.deepEqual(probe.chats.at(-1).map(item => item.role), ['system', 'user']);
  assert.equal(await sourceState(a.userId, 'I enjoy watercolor'), 'none');
  await json('/projects/' + project.id, a.accessToken, 'PATCH', { status: 'completed' });
  await json('/projects/' + project.id, a.accessToken, 'DELETE', null, 204);
  await db('jarvis_conversations').where({ id: chat.id }).update({ last_activity_at: new Date(0) });
  assert.equal((await get('/conversations', a.accessToken)).expired, 1);
  assert.equal((await request('/conversations/' + chat.id, a.accessToken)).status, 404);
  assert.equal((await json('/conversations/expired', a.accessToken, 'DELETE')).removed, 1);
});

test('malformed structured output and denied extraction budget leave successful chat intact', async () => {
  const a = await signup('budget-memory');
  await prefs(a.accessToken, { automaticMemory: true });
  const chat = await begin(a.accessToken);
  probe.invalid = true;
  try {
    await stream(await send(a.accessToken, chat.id, 'I enjoy cycling'));
    await extractionFinished(a.userId, 'I enjoy cycling');
  } finally { probe.invalid = false; }
  assert.equal((await memoryList(a.accessToken, 'candidate')).length, 0);
  const invalid = await db('jarvis_token_usage').where({ user_id: a.userId, purpose: 'memory_extraction' }).first();
  assert.equal(invalid.error_code, 'INVALID_PROVIDER_RESPONSE');

  const b = await signup('limited-memory');
  await prefs(b.accessToken, { automaticMemory: true });
  const another = await begin(b.accessToken);
  const message = 'I enjoy cycling';
  await stream(await send(b.accessToken, another.id, message));
  await db('jarvis_budgets').insert({ scope_key: b.userId, user_id: b.userId, period: 'daily', limit_micros: 1 });
  await extractionFinished(b.userId, message);
  assert.equal(await sourceState(b.userId, message), 'skipped');
  assert.equal((await db('jarvis_token_usage').where({ user_id: b.userId, purpose: 'memory_extraction' })).length, 0);
  assert.equal((await get('/conversations/' + another.id, b.accessToken)).turns[0].status, 'completed');
});
