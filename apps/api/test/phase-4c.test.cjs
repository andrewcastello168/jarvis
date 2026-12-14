const assert = require('node:assert/strict');
const { randomBytes, randomUUID } = require('node:crypto');
const { setTimeout: delay } = require('node:timers/promises');
const { before, after, test } = require('node:test');
const knex = require('knex');
const { createApp } = require('../dist/app');
const { readConfig } = require('../dist/config');
const { BrainService } = require('../dist/ai/service');
const { MockProvider } = require('../dist/ai/providers');
const { DiscoveryPoller } = require('../dist/discovery/poller');
const { SecureFeedHttp } = require('../dist/discovery/http');
const { RadarRanking } = require('../dist/radar/ranking');
const { TopicCatalog, createTopic } = require('../dist/topics/catalog');
const { TopicJobs, Fenced } = require('../dist/topics/jobs');
const { TopicWorker } = require('../dist/topics/worker');
const { advertisedFeeds, BraveWebSearch, MockWebSearch, searchCandidate } = require('../dist/topics/search');
const { resolvePrompt } = require('../dist/topics/scoring');
const { publicPhrase, coverageKey, resolutionKey } = require('../dist/topics/types');

const local = require('../knexfile.cjs');
const schema = 'jarvis_topics_test_' + randomBytes(6).toString('hex');
const migration = '202611290006_phase_4c_topics.cjs';
const model = { id: 'mock/topics-test', name: 'Topic fixtures', enabled: true, streaming: true, structuredOutput: true,
  maxInputTokens: 8192, maxOutputTokens: 512, timeoutMs: 4000, inputMicrosPerMillion: 1000000, outputMicrosPerMillion: 1000000 };
const config = readConfig({
  JARVIS_TOPIC_IMMEDIATE_MS: '0',
  JARVIS_JWT_SECRET: randomBytes(32).toString('hex'), JARVIS_AI_MODE: 'mock',
  JARVIS_AI_MODELS_JSON: JSON.stringify([model]),
  JARVIS_AI_ROUTES_JSON: JSON.stringify(Object.fromEntries(['assistant_chat', 'topic_resolution', 'topic_expansion', 'topic_source_relevance'].map(purpose => [purpose, model.id]))),
  JARVIS_SEARCH_ACCOUNT_LIMIT: '12', JARVIS_TOPIC_TRUSTED_HOSTS: 'engineering.example.com,db.example.com,frontend.example.com',
  JARVIS_AI_REQUESTS_PER_MINUTE: '20',
});
const workConfig = { ...config, discovery: { ...config.discovery, hostGapMs: 0, timeoutMs: 80 } };
const active = () => new AbortController().signal;
const expansions = {
  'Backend Development': { keywords: ['API development', 'database systems'], facets: ['backend', 'database'] },
  PostgreSQL: { keywords: ['postgresql database'], facets: ['postgresql'] },
  'Full Stack Dev': { keywords: ['web frontend', 'database systems', 'API development'], facets: ['backend', 'database', 'frontend'] },
  Gardening: { keywords: ['public gardens'], facets: ['gardening'] },
};
class Probe extends MockProvider {
  calls = [];
  async complete(request, signal) {
    const result = await super.complete(request, signal);
    if (!request.structured?.name.startsWith('jarvis_topic_')) return result;
    const input = JSON.parse(request.messages.at(-1).content);
    this.calls.push({ name: request.structured.name, input });
    if (request.structured.name === 'jarvis_topic_resolution') {
      const decision = input.label === 'Backend Systems' ? 'ambiguous' : 'related';
      return { ...result, text: JSON.stringify({ decision, topicId: input.candidates[0].id }) };
    }
    if (expansions[input.name]) return { ...result, text: JSON.stringify({ ...expansions[input.name], description: 'Public topic fixture', language: 'en' }) };
    return result;
  }
}
const probe = new Probe(0);
const engineering = 'https://engineering.example.com/feed.xml';
const database = 'https://db.example.com/rss.xml';
const frontend = 'https://frontend.example.com/atom.xml';
const garden = 'https://gardening.example.com/rss.xml';
const disabled = 'https://disabled.example.com/feed.xml';
const search = new MockWebSearch({
  'Backend Development backend rss atom feed': [engineering],
  'Backend Development database rss atom feed': [database, 'http://invalid.example/feed.xml'],
  'Full Stack Dev frontend rss atom feed': ['https://frontend.example.com/news/a-page'],
  'Gardening rss atom feed': [disabled, garden],
});
const calls = { search: [], feed: [], home: [] };
const hosted = {
  [engineering]: rss('Engineering Blog', 'Backend API development', ['Backend Development for product teams', 'An alpine ski race']),
  [database]: rss('Database Blog', 'PostgreSQL database systems', ['PostgreSQL database systems in practice']),
  [frontend]: '<feed xmlns="http://www.w3.org/2005/Atom"><title>Frontend Blog</title><subtitle>Web frontend</subtitle><entry><id>urn:article:frontend</id><title>Web frontend interaction design</title><link href="https://frontend.example.com/editorial"/><summary>Web frontend practice</summary></entry></feed>',
  [garden]: rss('Gardening Gazette', 'Gardening and public gardens', ['Public gardens to visit']),
};
function rss(title, description, items) {
  const entries = items.map((item, index) => '<item><title>' + item + '</title><link>https://articles.example.com/' +
    encodeURIComponent(title) + '/' + index + '</link><description>' + item + '</description></item>').join('');
  return '<rss version="2.0"><channel><title>' + title + '</title><description>' + description + '</description>' + entries + '</channel></rss>';
}
const html = '<html><head><script>throw new Error("never execute");</script><link rel="alternate" type="application/atom+xml" href="/atom.xml"></head></html>';
const transport = {
  search: { kind: 'mock', search: (query, signal) => { calls.search.push(query); return search.search(query, signal); } },
  feed: { fetch: async endpoint => {
    calls.feed.push(endpoint);
    if (!hosted[endpoint]) throw new Error('Unexpected feed request');
    return { url: new URL(endpoint), body: hosted[endpoint], status: 200, etag: null, lastModified: null };
  } },
  publisher: { publisherHome: async endpoint => {
    calls.home.push(endpoint);
    assert.equal(endpoint, 'https://frontend.example.com/');
    return { url: new URL(endpoint), html };
  } },
};
let admin, db, app, base, catalog, brain, ranking, worker, legacyId, backendId, people, watchOne;
const read = table => db(table).select('*');

async function json(path, account, method = 'GET', body, expected = 200) {
  const response = await fetch(base + path, {
    method, headers: { ...(account ? { Authorization: 'Bearer ' + account.accessToken } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = response.status === 204 ? null : await response.json();
  assert.equal(response.status, expected, JSON.stringify(data));
  return data;
}
async function user(name, allow = true, interests = []) {
  const account = await json('/auth/register', null, 'POST', { email: name + '@example.test',
    displayName: 'Private reader', password: 'fixture-password-only' }, 201);
  await json('/profile/onboarding', account, 'POST', { displayName: 'Private reader', language: 'English', timezone: 'UTC', interests, goals: [] });
  if (allow) await json('/preferences', account, 'PATCH', { privacy: { sourceDiscoveryConsent: true } });
  return account;
}
const watch = (account, topic, expected = 201) => json('/radar/watchlists', account, 'POST', { topic, priority: 4 }, expected);
const details = (account, id, expected = 200) => json('/topics/watchlists/' + id, account, 'GET', undefined, expected);
const discover = (account, id, publicLabel, expected = 202, choice) =>
  json('/topics/watchlists/' + id + '/discover', account, 'POST', { publicLabel, confirmedPublic: true, choice }, expected);
async function drain() {
  const states = [];
  for (let i = 0; i < 12; i++) {
    const result = await worker.runOne(active());
    if (result.state === 'idle') return states;
    states.push(result.state);
    await delay(100);
  }
  assert.fail('Topic worker did not become idle: ' + states.join(','));
}
const mappingNames = topicId => db('jarvis_topic_sources as m').join('jarvis_sources as s', 's.id', 'm.source_id')
  .where('m.topic_id', topicId).orderBy('s.name').pluck('s.name');

before(async () => {
  assert.equal(local.connection.host, '127.0.0.1');
  assert.equal(local.connection.database, 'jarvis_dev');
  admin = knex(local);
  await admin.raw('create schema ??', [schema]);
  db = knex({ ...local, searchPath: [schema], migrations: { ...local.migrations, schemaName: schema } });
  for (let i = 0; i < 5; i++) await db.migrate.up();
  const [legacy] = await db('jarvis_users').insert({ email: 'legacy@example.test', password_hash: 'fixture-only' }).returning('id');
  [{ id: legacyId }] = await db('jarvis_watchlists').insert({ user_id: legacy.id, topic: 'Old private label', normalized_topic: 'old private label', priority: 5 }).returning('id');
  assert.deepEqual((await db.migrate.up())[1], [migration]);
  // This suite verifies the historical nomination flow before the V1 master catalog is applied.
  for (let i = 0; i < 6; i++) await db.migrate.up();
  app = await createApp(db, config, true, probe);
  await app.listen(0, '127.0.0.1');
  base = await app.getUrl();
  catalog = app.get(TopicCatalog);
  brain = app.get(BrainService);
  ranking = app.get(RadarRanking);
  worker = new TopicWorker(db, workConfig, transport, brain, catalog);
});

after(async () => {
  try {
    if (app) await app.close();
    if (db && await db.schema.hasTable('jarvis_topics')) {
      assert.deepEqual((await db.migrate.down({ name: migration }))[1], [migration]);
      assert.equal(await db.schema.hasTable('jarvis_topics'), false);
      assert.equal(await db.schema.hasColumn('jarvis_watchlists', 'topic_id'), false);
      assert.equal((await db('jarvis_watchlists').where({ id: legacyId }).first()).topic, 'Old private label');
      assert.equal((await db('jarvis_sources').where({ endpoint_url: engineering }).first())?.discovery_origin, 'operator');
      assert.ok((await db('jarvis_token_usage').where({ purpose: 'article_classification' })).length);
    }
  } finally {
    if (db) await db.destroy();
    if (admin) {
      await admin.raw('drop schema if exists ?? cascade', [schema]);
      await admin.destroy();
    }
  }
});

test('migration preserves existing private rows without nominating or publishing them', async () => {
  const row = await db('jarvis_watchlists').where({ id: legacyId }).first();
  assert.equal(row.topic, 'Old private label');
  assert.equal(row.priority, 5);
  assert.equal(row.topic_id, null);
  assert.equal(row.discovery_key, null);
  assert.deepEqual(await read('jarvis_topics'), []);
  assert.deepEqual(await read('jarvis_topic_jobs'), []);
});

test('four subscribers share three sources, ordinary polling makes no AI calls, and Radar is private', async () => {
  people = await Promise.all([user('backend'), user('backend-alias'), user('reader-postgresql'), user('fullstack')]);
  const [one, two, three, four] = people;
  watchOne = await watch(one, 'Backend Development');
  assert.equal((await details(one, watchOne.id)).state, 'local');
  await discover(one, watchOne.id, 'Backend Development');
  assert.deepEqual(await drain(), ['resolved', 'complete']);
  const a = await db('jarvis_topics').where({ normalized_name: 'backend development' }).first();
  backendId = a.id;
  assert.equal(a.expansion_version, 1);
  assert.deepEqual(await mappingNames(a.id), ['Database Blog', 'Engineering Blog']);
  assert.equal((await details(one, watchOne.id)).ready, false);

  const alias = await watch(two, 'Backend Dev');
  const before = calls.search.length;
  await discover(two, alias.id, 'Backend Dev');
  assert.deepEqual(await drain(), ['resolved']);
  assert.equal((await details(two, alias.id)).topicName, 'Backend Development');
  assert.equal(calls.search.length, before);
  await watch(two, 'Ｂａｃｋｅｎｄ　 Development', 409);
  await discover(two, alias.id, 'Backend Dev');
  assert.deepEqual(await drain(), []);
  const aliasRow = await db('jarvis_topic_aliases').where({ normalized_alias: 'backend dev' }).first();
  assert.equal(aliasRow.topic_id, a.id);

  const sql = await watch(three, 'PostgreSQL');
  await discover(three, sql.id, 'PostgreSQL');
  assert.deepEqual(await drain(), ['resolved', 'complete']);
  const b = await db('jarvis_topics').where({ normalized_name: 'postgresql' }).first();
  assert.notEqual(a.id, b.id);
  assert.deepEqual(await mappingNames(b.id), ['Database Blog']);
  assert.equal((await details(three, sql.id)).sources[0].origin, 'reuse');
  assert.equal(calls.search.length, before);

  const full = await watch(four, 'Full Stack Dev');
  await discover(four, full.id, 'Full Stack Dev');
  assert.deepEqual(await drain(), ['resolved', 'complete']);
  const c = await db('jarvis_topics').where({ normalized_name: 'full stack dev' }).first();
  assert.notEqual(c.id, a.id);
  assert.deepEqual(await mappingNames(c.id), ['Database Blog', 'Engineering Blog', 'Frontend Blog']);
  assert.equal((await read('jarvis_sources')).length, 3);
  assert.deepEqual(calls.home, ['https://frontend.example.com/']);
  assert.ok(!calls.feed.includes(disabled));

  const searches = await read('jarvis_web_search_usage');
  assert.equal(searches.length, 3);
  assert.ok(searches.every(record => record.status === 'complete' && record.provider === 'mock'));
  assert.deepEqual(new Set(searches.map(record => record.user_id)), new Set([one.userId, four.userId]));
  const brainCalls = probe.calls.length;
  const billed = await read('jarvis_token_usage');
  const budgetRows = billed.length;
  assert.ok(billed.some(row => row.purpose === 'topic_expansion' && row.simulated && Number(row.charged_micros) > 0));
  const poller = new DiscoveryPoller(db, workConfig.discovery, transport.feed);
  assert.equal((await poller.runCycle(active())).length, 3);
  assert.deepEqual(await poller.runCycle(active()), []);
  assert.equal((await read('jarvis_polling_logs')).length, 3);
  assert.equal((await read('jarvis_articles')).length, 4);
  assert.equal(probe.calls.length, brainCalls);
  assert.equal((await read('jarvis_token_usage')).length, budgetRows);
  assert.equal((await details(one, watchOne.id)).ready, true);

  const [dbArticle] = await db('jarvis_articles').whereLike('title', 'PostgreSQL%');
  await json('/radar/feedback/' + dbArticle.id, two, 'PATCH', { dismissed: true });
  const recommendations = [];
  for (const person of people) {
    await ranking.runOne(active(), person.userId);
    const result = await json('/radar/feed', person);
    recommendations.push(result.items.map(item => item.title).sort());
  }
  assert.equal(new Set(recommendations.map(items => items.join('|'))).size, 4, JSON.stringify(recommendations));
  assert.ok(recommendations.flat().some(title => title.startsWith('Web frontend')));
  assert.ok(!recommendations.flat().some(title => title.includes('ski race')));
  const browse = await json('/radar/watchlists/' + full.id + '/articles', four);
  assert.ok(browse.items.some(item => item.title.startsWith('Web frontend')));
  await json('/radar/watchlists/' + alias.id, two, 'DELETE', undefined, 204);
  assert.deepEqual(await mappingNames(a.id), ['Database Blog', 'Engineering Blog']);
});

test('an Indonesian alias is exact, ambiguous matches stay local, and ownership and consent are enforced', async () => {
  const id = await db.transaction(tx => createTopic(tx, 'Photography'));
  const [one, two, three] = people;
  assert.deepEqual((await json('/topics?q=Fotografi', three)).map(topic => topic.name), ['Photography']);
  assert.equal(await db('jarvis_topic_aliases').where({ normalized_alias: 'fotografi' }).first(), undefined);
  await catalog.addAlias(id, 'Fotografi');
  const secondLabel = await watch(three, 'Ｆｏｔｏｇｒａｆｉ');
  const english = await watch(two, 'Photography');
  assert.equal((await details(three, secondLabel.id)).topicName, 'Photography');
  assert.equal((await details(two, english.id)).topicName, 'Photography');
  await details(two, secondLabel.id, 404);
  await discover(two, secondLabel.id, 'Photography', 404);
  const publicTopics = await json('/topics?q=Fotogr', three);
  assert.deepEqual(publicTopics.map(topic => topic.name), ['Photography']);
  assert.ok(!JSON.stringify(publicTopics).includes(three.userId));

  const unclear = await watch(three, 'Backend Systems');
  await discover(three, unclear.id, 'Backend Systems');
  assert.deepEqual(await drain(), ['ambiguous']);
  const waiting = await details(three, unclear.id);
  assert.equal(waiting.state, 'ambiguous');
  assert.ok(waiting.options.some(candidate => candidate.id === backendId));
  await discover(three, unclear.id, 'Backend Systems', 404, randomUUID());
  await discover(three, unclear.id, 'Backend Systems', 202, backendId);
  assert.equal((await details(three, unclear.id)).topicName, 'Backend Development');
  assert.equal(await db('jarvis_topic_aliases').where({ normalized_alias: 'backend systems' }).first(), undefined);

  const privateReader = await user('privacy-reader', false);
  const gardening = await watch(privateReader, 'Gardening');
  await discover(privateReader, gardening.id, 'Gardening', 409);
  const count = calls.search.length;
  await json('/preferences', privateReader, 'PATCH', { privacy: { sourceDiscoveryConsent: true, radarAiConsent: false } });
  const secret = await watch(privateReader, 'Confidential employer project');
  await discover(privateReader, secret.id, 'Confidential employer project', 400);
  await discover(privateReader, gardening.id, 'Something else', 400);
  await discover(privateReader, gardening.id, 'Gardening');
  await json('/preferences', privateReader, 'PATCH', { privacy: { sourceDiscoveryConsent: false } });
  assert.deepEqual(await drain(), []);
  assert.equal((await details(privateReader, gardening.id)).state, 'consent_off');
  assert.equal(calls.search.length, count);

  await db('jarvis_sources').insert({ name: 'Disabled Gardening Blog', endpoint_url: disabled, endpoint_host: 'disabled.example.com',
    connector: 'rss', poll_interval_seconds: 1800, status: 'disabled' });
  await json('/preferences', privateReader, 'PATCH', { privacy: { sourceDiscoveryConsent: true } });
  assert.deepEqual(await drain(), ['resolved', 'review']);
  const topic = await db('jarvis_topics').where({ normalized_name: 'gardening' }).first();
  assert.equal((await details(privateReader, gardening.id)).pendingReviews, 1);
  assert.equal(await db('jarvis_sources').where({ endpoint_url: garden }).first(), undefined);
  assert.equal((await db('jarvis_sources').where({ endpoint_url: disabled }).first()).status, 'disabled');
  assert.ok(!calls.feed.includes(disabled));
  assert.deepEqual(await worker.approve(topic.id, garden, active()), { state: 'covered' });
  assert.deepEqual(await mappingNames(topic.id), ['Gardening Gazette']);
  assert.equal((await db('jarvis_sources').where({ endpoint_url: garden }).first()).allow_full_content, false);
  assert.equal((await details(one, watchOne.id)).topicName, 'Backend Development');
});

test('concurrent normalization shares one job, stale leases cannot apply results, and quotas reserve before dispatch', async () => {
  const [one, two] = people;
  const [a, b] = await Promise.all([watch(one, 'Jazz History'), watch(two, 'Ｊａｚｚ　Ｈｉｓｔｏｒｙ')]);
  await Promise.all([discover(one, a.id, 'Jazz History'), discover(two, b.id, 'Jazz History')]);
  const jobs = new TopicJobs(db, workConfig);
  const key = resolutionKey('Jazz History');
  const claims = await Promise.all([jobs.claim(key), jobs.claim(key)]);
  assert.equal(claims.filter(Boolean).length, 1);
  const stale = claims.find(Boolean);
  await db('jarvis_topic_jobs').where({ key }).update({ lease_until: new Date(0) });
  const current = await jobs.claim(key);
  assert.notEqual(stale.token, current.token);
  await assert.rejects(jobs.fenced(stale, async () => assert.fail('stale worker wrote data')), Fenced);
  assert.equal(await jobs.finish(stale, 'complete'), false);
  await db('jarvis_topic_jobs').where({ key }).update({ lease_until: new Date(0) });
  const resolved = await worker.runOne(active(), key);
  assert.equal(resolved.state, 'resolved');
  assert.equal((await db('jarvis_topics').where({ normalized_name: 'jazz history' })).length, 1);
  assert.equal((await details(one, a.id)).topicName, (await details(two, b.id)).topicName);

  const quota = new TopicWorker(db, { ...workConfig, topics: { ...workConfig.topics, daily: 0 } }, transport, brain, catalog);
  const before = calls.search.length;
  const aiBefore = probe.calls.length;
  const coverage = coverageKey(resolved.topicId);
  await db('jarvis_budgets').insert({ scope_key: 'application', period: 'daily', limit_micros: 0 }).onConflict(['scope_key', 'period']).merge();
  assert.equal((await worker.runOne(active(), coverage)).state, 'retry');
  assert.equal(probe.calls.length, aiBefore);
  await db('jarvis_budgets').where({ scope_key: 'application', period: 'daily' }).update({ limit_micros: config.ai.appDaily });
  await db('jarvis_topic_jobs').where({ key: coverage }).update({ next_at: new Date(0) });
  assert.equal((await quota.runOne(active(), coverageKey(resolved.topicId))).state, 'retry');
  assert.equal(calls.search.length, before);
  let failedCalls = 0;
  const broken = new TopicWorker(db, workConfig, { ...transport, search: { kind: 'mock', search: async () => {
    failedCalls++;
    throw new Error('Fixture upstream disconnected');
  } } }, brain, catalog);
  await db('jarvis_topic_jobs').where({ key: coverage }).update({ next_at: new Date(0), failures: 0 });
  assert.equal((await broken.runOne(active(), coverage)).state, 'retry');
  await db('jarvis_topic_jobs').where({ key: coverage }).update({ next_at: new Date(0) });
  assert.equal((await broken.runOne(active(), coverage)).state, 'complete');
  assert.equal(failedCalls, 1);
  assert.equal((await db('jarvis_web_search_usage').where({ topic_id: resolved.topicId }).first()).status, 'unknown');
});

test('HTML and search transport enforce bounded safe feed discovery', async () => {
  const html = '<head><base href="https://evil.example.org/"><link rel="alternate" type="application/rss+xml" href="/rss.xml">' +
    '<link rel="alternate" type="application/rss+xml" href="https://169.254.169.254/rss">' +
    '<link rel="alternate" type="application/atom+xml" href="//evil.example.org/atom.xml">' +
    '<template><link rel="alternate" type="application/atom+xml" href="/inert.xml"></template>' +
    '<script>"<link rel=alternate type=application/rss+xml href=/attacker>"</script></head>' +
    '<body><link rel="alternate" type="application/rss+xml" href="/body.xml"></body>';
  assert.deepEqual(advertisedFeeds(html, new URL('https://publisher.example.com/')), ['https://publisher.example.com/rss.xml']);
  assert.deepEqual(advertisedFeeds(' '.repeat(262145), new URL('https://publisher.example.com/')), []);
  assert.equal(searchCandidate('http://publisher.example.com/rss'), null);
  assert.equal(searchCandidate('https://publisher.example.com/rss?utm_campaign=fixture').url.href, 'https://publisher.example.com/rss');
  assert.equal(searchCandidate('https://publisher.example.com/articles/story').url.href, 'https://publisher.example.com/');
  assert.equal(publicPhrase('my account 123456789'), null);
  assert.equal(publicPhrase('proyek rahasia'), null);
  assert.equal(resolvePrompt('Other label', [{ id: 'known', name: 'Known' }]).structured.validate({ decision: 'equivalent', topicId: 'forged' }), false);
  const visited = [];
  const pinned = new SecureFeedHttp(262144, async () => [{ address: '93.184.216.34', family: 4 }],
    async (url, ip, headers) => {
      visited.push(url.href);
      assert.equal(ip.address, '93.184.216.34');
      assert.equal(headers['X-Subscription-Token'], 'fixture-key');
      assert.equal(url.hostname, 'api.search.brave.com');
      assert.equal(url.searchParams.get('count'), '5');
      return { status: 200, headers: {}, body: Buffer.from(JSON.stringify({ web: { results: [{ url: engineering }] } })) };
    });
  assert.deepEqual(await new BraveWebSearch('fixture-key', pinned).search('backend rss atom feed', active()), [engineering]);
  assert.equal(visited.length, 1);
  const privateDns = new SecureFeedHttp(1024, async () => [{ address: '127.0.0.1', family: 4 }],
    async () => assert.fail('private connection opened'));
  await assert.rejects(privateDns.publisherHome('https://publisher.example.com/', active()), error => error.code === 'DNS_POLICY');
});

test('revoking consent while search is in flight fences its results', async () => {
  const [owner] = people;
  const protectedWatch = await watch(owner, 'Ceramics');
  await discover(owner, protectedWatch.id, 'Ceramics');
  const resolved = await worker.runOne(active(), resolutionKey('Ceramics'));
  let release;
  let entered;
  const enteredSearch = new Promise(resolve => { entered = resolve; });
  const hold = new Promise(resolve => { release = resolve; });
  const inFlight = new TopicWorker(db, workConfig, { ...transport, search: { kind: 'mock', search: async () => {
    entered();
    await hold;
    return [garden];
  } } }, brain, catalog);
  const before = calls.feed.length;
  const job = inFlight.runOne(active(), coverageKey(resolved.topicId));
  await Promise.race([enteredSearch, delay(2000).then(() => assert.fail('Search never started'))]);
  try {
    await json('/preferences', owner, 'PATCH', { privacy: { sourceDiscoveryConsent: false } });
  } finally { release(); }
  assert.equal((await job).state, 'retry');
  assert.equal((await details(owner, protectedWatch.id)).state, 'consent_off');
  assert.equal(calls.feed.length, before);
  assert.deepEqual(await mappingNames(resolved.topicId), []);
});
