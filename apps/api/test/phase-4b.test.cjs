const assert = require('node:assert/strict');
const { randomBytes, randomUUID } = require('node:crypto');
const { setTimeout: delay } = require('node:timers/promises');
const { before, after, test } = require('node:test');
const knex = require('knex');
const { createApp } = require('../dist/app');
const { readConfig } = require('../dist/config');
const { BrainService } = require('../dist/ai/service');
const { MockProvider } = require('../dist/ai/providers');
const { RadarRanking } = require('../dist/radar/ranking');
const { words } = require('../dist/radar/candidates');
const { scoringRequest } = require('../dist/radar/scoring');

const local = require('../knexfile.cjs');
const schema = 'jarvis_radar_test_' + randomBytes(6).toString('hex');
const migration = '202611290005_phase_4b_radar.cjs';
const model = { id: 'mock/radar-tests', name: 'Radar tests', enabled: true, streaming: true, structuredOutput: true,
  maxInputTokens: 8192, maxOutputTokens: 512, timeoutMs: 4000, inputMicrosPerMillion: 1000000, outputMicrosPerMillion: 1000000 };
const config = readConfig({
  JARVIS_JWT_SECRET: randomBytes(32).toString('hex'), JARVIS_AI_MODE: 'mock',
  JARVIS_AI_MODELS_JSON: JSON.stringify([model]),
  JARVIS_AI_ROUTES_JSON: '{"assistant_chat":"mock/radar-tests","radar_scoring":"mock/radar-tests"}',
  JARVIS_AI_REQUESTS_PER_MINUTE: '3', JARVIS_RADAR_AI_ENABLED: 'true', JARVIS_RADAR_AI_RUNS_PER_DAY: '8',
  JARVIS_RADAR_RUNS_PER_DAY: '4',
});
class Probe extends MockProvider {
  calls = [];
  mode;
  gate;
  async complete(request, signal) {
    if (request.structured?.name !== 'jarvis_radar_relevance') return super.complete(request, signal);
    const candidates = JSON.parse(request.messages.at(-1).content);
    this.calls.push(candidates);
    if (this.gate) await this.gate;
    const result = await super.complete(request, signal);
    const { items } = JSON.parse(result.text);
    if (this.mode === 'low') for (const item of items) item.score = 20;
    if (this.mode === 'invalid') items[0].explanation = 'Invented private proof';
    return { ...result, text: JSON.stringify({ items }) };
  }
}
const probe = new Probe(0);
const active = () => new AbortController().signal;
let db, admin, app, base, ranking, articles, source;

async function json(path, account, method = 'GET', body, expected = 200) {
  const response = await fetch(base + path, {
    method, headers: { ...(account ? { Authorization: 'Bearer ' + account.accessToken } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = response.status === 204 ? null : await response.json();
  assert.equal(response.status, expected, JSON.stringify(data));
  return data;
}
async function user(name, interests = [], language = 'English') {
  const account = await json('/auth/register', null, 'POST', {
    email: name + '@example.test', displayName: 'Private account name', password: 'fixture-password-only',
  }, 201);
  await json('/profile/onboarding', account, 'POST', { displayName: 'Private account name', language, timezone: 'UTC', interests, goals: [] });
  return account;
}
const consent = (account, body = { radarAiConsent: true }) => json('/preferences', account, 'PATCH', { privacy: body });
const feed = account => json('/radar/feed', account);
const rank = account => ranking.runOne(active(), account.userId);
const state = account => db('jarvis_radar_state').where({ user_id: account.userId });
const due = account => state(account).update({ next_run_at: new Date(0) });
const usage = account => db('jarvis_token_usage').where({ user_id: account.userId, purpose: 'radar_scoring' });
const watch = (account, body, expected = 201) => json('/radar/watchlists', account, 'POST', body, expected);
const fixtures = [
  ['developer-testing', 'Software engineering teams test with NestJS', 'Practical testing patterns for dependable APIs.', ['software engineering', 'nestjs'], 'en'],
  ['developer-architecture', 'Software engineering lessons for platform teams', 'How product groups make resilient services.', ['software engineering'], 'en'],
  ['photographer', 'Photography walks at dawn', 'Make better photographs with soft morning light.', ['photography'], 'en'],
  ['indonesia', 'Panduan fotografi jalanan di Bandung', 'Latihan fotografi jalanan untuk pemula.', ['fotografi jalanan'], 'id'],
  ['unrelated', 'A history of alpine skiing', 'The early decades of winter racing and mountain sports.', ['winter sport'], 'en'],
];
before(async () => {
  assert.equal(local.connection.host, '127.0.0.1');
  assert.equal(local.connection.database, 'jarvis_dev');
  admin = knex(local);
  await admin.raw('create schema ??', [schema]);
  db = knex({ ...local, searchPath: [schema], migrations: { ...local.migrations, schemaName: schema } });
  assert.ok((await db.migrate.latest())[1].includes(migration));
  app = await createApp(db, config, true, probe);
  await app.listen(0, '127.0.0.1');
  base = await app.getUrl();
  ranking = app.get(RadarRanking);
});

after(async () => {
  try {
    if (app) await app.close();
    if (db) {
      await db.migrate.down({ name: '202612250019_intelligence.cjs' });
      await db.migrate.down({ name: '202612230017_consumer.cjs' });
      await db.migrate.down({ name: '202612220016_v2.cjs' });
      await db.migrate.down({ name: '202611290008_phase_6a_plugins.cjs' });
      await db.migrate.down({ name: '202611290007_phase_5_proactive.cjs' });
      await db.migrate.down({ name: '202611290006_phase_4c_topics.cjs' });
      assert.deepEqual((await db.migrate.down({ name: migration }))[1], [migration]);
      for (const table of ['jarvis_feed', 'jarvis_feedback', 'jarvis_watchlists', 'jarvis_radar_state']) {
        assert.equal(await db.schema.hasTable(table), false);
      }
      assert.equal(await db.schema.hasTable('jarvis_articles'), true);
    }
  } finally {
    if (db) await db.destroy();
    if (admin) {
      await admin.raw('drop schema if exists ?? cascade', [schema]);
      await admin.destroy();
    }
  }
});

test('empty registry and source-free topics stay useful without scoring', async () => {
  const a = await user('empty-reader', ['Photography']);
  await consent(a);
  const created = await watch(a, { topic: 'Michael Jackson', priority: 4 });
  const empty = await json('/radar/watchlists/' + created.id + '/articles', a);
  assert.deepEqual(empty.items, []);
  assert.deepEqual(await rank(a), { outcome: 'empty', calls: 0 });
  assert.equal((await usage(a)).length, 0);
  assert.equal((await feed(a)).items.length, 0);
  const first = await json('/radar/refresh', a, 'POST', undefined, 202);
  const again = await json('/radar/refresh', a, 'POST', undefined, 202);
  assert.equal(first.nextRefreshAt, again.nextRefreshAt);
  assert.equal(probe.calls.length, 0);

  [source] = await db('jarvis_sources').insert({
    name: 'The Commons Journal', endpoint_url: 'https://journal.example.com/rss', endpoint_host: 'journal.example.com',
    website_url: 'https://journal.example.com/', connector: 'rss', poll_interval_seconds: 1800,
  }).returning('*');
  articles = await db('jarvis_articles').insert(fixtures.map(([key, title, excerpt, topics, language], index) => ({
    source_id: source.id, canonical_url: 'https://journal.example.com/' + key,
    title, excerpt, topics, language, identity_keys: [key], attribution_ids: [source.id],
    published_at: new Date(Date.now() - index * 3600000), fetched_at: new Date(),
  }))).returning('*');
});

test('English and Indonesian lexical matches, free-text CRUD, optional sources, and ownership', async () => {
  assert.deepEqual(words('Ｐｈｏｔｏｇｒａｐｈｙ dan ｆｏｔｏｇｒａｆｉ'), ['photography', 'fotografi']);
  const a = await user('indonesia-reader', [], 'Bahasa Indonesia');
  const stranger = await user('watch-stranger');
  const topic = await watch(a, { topic: 'Ｆｏｔｏｇｒａｆｉ　Jalanan', priority: 4 });
  await watch(a, { topic: ' fotografi  jalanan ' }, 409);
  await watch(a, { topic: 'Photography', sourceId: source.id }, 400);
  const followed = await watch(a, { sourceId: source.id });
  assert.equal((await json('/radar/watchlists/' + followed.id + '/articles', a)).items.length, 5);
  const browse = await json('/radar/watchlists/' + topic.id + '/articles', a);
  assert.deepEqual(browse.items.map(row => row.id), [articles[3].id]);
  await json('/radar/watchlists/' + topic.id + '/articles', stranger, 'GET', undefined, 404);
  await json('/radar/watchlists/' + topic.id, stranger, 'PATCH', { enabled: false }, 404);
  await json('/radar/watchlists/' + topic.id, stranger, 'DELETE', undefined, 404);
  const paused = await json('/radar/watchlists/' + topic.id, a, 'PATCH', { topic: 'Fotografi jalanan', enabled: false, priority: 2 });
  assert.equal(paused.enabled, false);
  assert.equal(paused.priority, 2);
  assert.equal((await json('/radar/watchlists/' + topic.id + '/articles', a)).items.length, 1);
  await json('/radar/watchlists/' + topic.id, a, 'PATCH', { enabled: true });
  await json('/radar/watchlists/' + topic.id, a, 'DELETE', undefined, 204);
  assert.equal((await json('/radar/watchlists', a)).length, 1);
});

test('the same collection produces distinct recommendations and only relevant batches reach the model', async () => {
  const developer = await user('developer-reader', ['Software Engineering']);
  const photographer = await user('photo-reader', ['Photography']);
  const before = probe.calls.length;
  for (const member of [developer, photographer]) await consent(member);
  await json('/memories', developer, 'POST', { kind: 'preference', content: 'Private password phrase software engineering' }, 201);
  assert.deepEqual(await rank(developer), { outcome: 'ranked', calls: 1 });
  assert.deepEqual(await rank(photographer), { outcome: 'ranked', calls: 1 });
  const sent = probe.calls.slice(before);
  assert.deepEqual(sent.map(batch => batch.map(item => item.articleId).sort()), [[articles[0].id, articles[1].id].sort(), [articles[2].id]]);
  assert.ok(!JSON.stringify(sent).includes('Private password phrase'));
  assert.ok(!JSON.stringify(sent).includes('developer-reader'));
  assert.ok(!JSON.stringify(sent).includes(developer.userId));
  assert.ok(!JSON.stringify(sent).includes('alpine skiing'));
  assert.deepEqual((await feed(developer)).items.map(row => row.id).sort(), [articles[0].id, articles[1].id].sort());
  assert.deepEqual((await feed(photographer)).items.map(row => row.id), [articles[2].id]);
  assert.equal((await feed(developer)).items[0].relevance.method, 'mock');
  assert.equal((await usage(developer)).length, 1);
  for (let index = 0; index < 2; index++) {
    await json('/radar/refresh', developer, 'POST', undefined, 202);
    await json('/radar/refresh', developer, 'POST', undefined, 202);
    await due(developer);
    assert.equal((await rank(developer)).calls, 0);
  }
  assert.equal((await usage(developer)).length, 1);
  assert.equal((await usage(developer))[0].simulated, true);
});

test('low scores and invalid evidence cannot become AI recommendations or trigger a replay', async () => {
  const low = await user('low-reader', ['Photography']);
  await consent(low);
  probe.mode = 'low';
  try {
    assert.deepEqual(await rank(low), { outcome: 'ranked', calls: 1 });
    assert.equal((await feed(low)).items.length, 0);
    await due(low);
    assert.equal((await rank(low)).calls, 0);
    assert.equal((await usage(low)).length, 1);
    assert.equal((await feed(low)).items.length, 0);
  } finally { probe.mode = undefined; }
  const invalid = await user('invalid-reader', ['Photography']);
  await consent(invalid);
  probe.mode = 'invalid';
  const before = probe.calls.length;
  try {
    assert.equal((await rank(invalid)).outcome, 'fallback');
    assert.equal((await feed(invalid)).items[0].relevance.method, 'heuristic');
    assert.equal((await usage(invalid))[0].error_code, 'INVALID_PROVIDER_RESPONSE');
    await due(invalid);
    await rank(invalid);
    assert.equal(probe.calls.length - before, 1);
    assert.equal((await usage(invalid)).length, 1);
  } finally { probe.mode = undefined; }
});

test('seen, reversible votes and dismissal, saved independence and preference invalidation', async () => {
  const a = await user('feedback-reader', ['Software Engineering']);
  const outsider = await user('feedback-stranger');
  const id = articles[0].id;
  await rank(a);
  await json('/radar/seen/' + id, outsider, 'PATCH', undefined, 204);
  assert.equal((await feed(a)).items.find(row => row.id === id).relevance.seenAt, null);
  await json('/radar/seen/' + id, a, 'PATCH', undefined, 204);
  assert.ok((await feed(a)).items.find(row => row.id === id).relevance.seenAt);
  await json('/radar/feedback/' + id, a, 'PATCH', { bookmarked: true, vote: 'like' });
  assert.equal((await json('/radar/feedback/' + id, outsider)).bookmarked, false);
  await json('/radar/feedback/' + id, a, 'PATCH', { vote: 'dislike' });
  assert.ok(!(await feed(a)).items.some(row => row.id === id));
  assert.ok((await feed(a)).items.some(row => row.id === articles[1].id));
  await json('/radar/feedback/' + id, a, 'PATCH', { vote: null, dismissed: true });
  await rank(a);
  assert.ok(!(await feed(a)).items.some(row => row.id === id));
  await json('/radar/feedback/' + id, a, 'PATCH', { dismissed: false });
  assert.ok((await feed(a)).items.some(row => row.id === id));
  await db('jarvis_feed').where({ user_id: a.userId }).update({ expires_at: new Date(0) });
  assert.deepEqual((await feed(a)).items, []);
  assert.equal((await json('/radar/saved', a)).items[0].id, id);
  assert.equal((await json('/radar/saved', outsider)).items.length, 0);
  await consent(a, { personalization: false, radarAiConsent: true });
  assert.deepEqual(await rank(a), { outcome: 'idle', calls: 0 });
  assert.equal((await usage(a)).length, 0);
  const tracked = await watch(a, { topic: 'Photography' });
  assert.equal((await json('/radar/watchlists/' + tracked.id + '/articles', a)).items[0].id, articles[2].id);
  await json('/radar/feedback/' + id, a, 'PATCH', { bookmarked: false });
  assert.deepEqual((await json('/radar/saved', a)).items, []);
});

test('concurrent ranking leases and mid-flight consent revocation fence the result', async () => {
  const a = await user('leased-reader', ['Photography']);
  await consent(a);
  let release;
  probe.gate = new Promise(resolve => { release = resolve; });
  const before = probe.calls.length;
  try {
    const first = rank(a);
    for (let step = 0; step < 80 && probe.calls.length === before; step++) await delay(20);
    assert.equal(probe.calls.length, before + 1);
    assert.deepEqual(await rank(a), { outcome: 'idle', calls: 0 });
    await consent(a, { radarAiConsent: false });
    release();
    assert.equal((await first).outcome, 'stale');
    assert.equal((await feed(a)).items.length, 0);
    assert.equal((await usage(a)).length, 1);
  } finally { release(); probe.gate = undefined; }
});

test('budget, rate, unavailable model, and UTC daily cap keep deterministic ranking usable', async () => {
  const limited = await user('budget-reader', ['Photography']);
  await consent(limited);
  await db('jarvis_budgets').insert({ user_id: limited.userId, scope_key: limited.userId, period: 'daily', limit_micros: 1 });
  assert.equal((await rank(limited)).outcome, 'fallback');
  assert.equal((await usage(limited)).length, 0);
  assert.equal((await feed(limited)).items[0].relevance.method, 'heuristic');

  const rate = await user('rate-reader', ['Photography']);
  await consent(rate);
  for (let pass = 0; pass < config.ai.requestsPerMinute; pass++) {
    await app.get(BrainService).complete({
      userId: rate.userId, requestId: randomUUID(), purpose: 'assistant_chat', messages: [{ role: 'user', content: 'Rate fixture' }],
    }, active());
  }
  assert.equal((await rank(rate)).outcome, 'fallback');
  assert.equal((await usage(rate)).length, 0);

  const off = rate;
  await due(off);
  const unavailable = new RadarRanking(db, config, { canRun: () => false, route: () => undefined }, app.get(require('../dist/assistant/context').ContextService));
  assert.equal((await unavailable.runOne(active(), off.userId)).outcome, 'unchanged');
  assert.equal((await feed(off)).items[0].relevance.method, 'heuristic');
  assert.equal((await usage(off)).length, 0);
  for (let index = 2; index < config.radar.runsPerDay; index++) {
    await due(off);
    await unavailable.runOne(active(), off.userId);
  }
  await due(off);
  assert.deepEqual(await unavailable.runOne(active(), off.userId), { outcome: 'idle', calls: 0 });
});


test('structured boundaries reject foreign IDs, duplicate results, invented proof, and out-of-range scores', () => {
  const batch = articles.slice(0, 2).map(article => ({
    article, type: 'direct', reasons: ['Matches one of your interests.'], kinds: ['interest'],
  }));
  const { structured } = scoringRequest(batch);
  const items = batch.map(candidate => ({ articleId: candidate.article.id, score: 79,
    explanation: candidate.reasons[0], recommendationType: candidate.type,
  }));
  assert.equal(structured.validate({ items }), true);
  for (const broken of [{ articleId: randomUUID() }, { articleId: items[1].articleId },
    { score: 101 }, { explanation: 'Invented account context' }, { recommendationType: 'exploration' }]) {
    assert.equal(structured.validate({ items: [{ ...items[0], ...broken }, items[1]] }), false);
  }
});
