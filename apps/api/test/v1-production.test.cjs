const assert = require('node:assert/strict');
const { createHmac, randomBytes, randomUUID } = require('node:crypto');
const { EventEmitter } = require('node:events');
const { after, before, test } = require('node:test');
const knex = require('knex');
const { createApp } = require('../dist/app');
const { readConfig } = require('../dist/config');
const { MockProvider } = require('../dist/ai/providers');
const { BrainService } = require('../dist/ai/service');
const { DiscoveryPoller } = require('../dist/discovery/poller');
const { storeArticles } = require('../dist/discovery/store');
const { ProactiveEngine } = require('../dist/proactive/engine');
const { RadarRanking } = require('../dist/radar/ranking');
const { TopicCatalog } = require('../dist/topics/catalog');
const { TopicCollection } = require('../dist/topics/collection');
const { TopicController } = require('../dist/topics/controller');
const { TopicWorker } = require('../dist/topics/worker');
const { resolutionKey } = require('../dist/topics/types');

const local = require('../knexfile.cjs');
const schema = 'jarvis_v1_test_' + randomBytes(6).toString('hex');
const cronSecret = randomBytes(32).toString('hex');
const env = {
  JARVIS_JWT_SECRET: randomBytes(32).toString('hex'), JARVIS_CRON_SECRET: cronSecret,
  JARVIS_AI_MODE: 'mock', JARVIS_RADAR_AI_ENABLED: 'true',
  JARVIS_AI_ROUTES_JSON: '{"assistant_chat":"mock/editorial","radar_scoring":"mock/editorial"}',
};
const config = readConfig(env);
const active = () => new AbortController().signal;
let admin, db, app, origin, user, source, ranking;
const day = 86_400_000;

function call(path, method = 'GET', body, headers = {}) {
  return fetch(origin + path, { method, headers: { 'Content-Type': 'application/json', ...headers },
    body: body === undefined ? undefined : JSON.stringify(body) });
}

function mine(path, method, body) {
  return call(path, method, body, { Authorization: 'Bearer ' + user.accessToken });
}

function signed(name, seconds = Math.floor(Date.now() / 1000)) {
  return {
    'X-Jarvis-Cron-Timestamp': String(seconds),
    'X-Jarvis-Cron-Signature': createHmac('sha256', Buffer.from(cronSecret, 'hex'))
      .update('POST /internal/jobs/' + name + ':' + seconds).digest('hex'),
  };
}

async function article(label, age = 0) {
  const now = new Date(Date.now() - age * day);
  return (await db('jarvis_articles').insert({
    source_id: source.id, canonical_url: 'https://fixture.example/' + label, title: 'Sailing ' + label,
    excerpt: 'Sailing preparation on a sailboat.', topics: ['sailing'], published_at: now, fetched_at: now,
    attribution_ids: [source.id], identity_keys: [randomUUID().replaceAll('-', '').repeat(2)],
  }).returning('*'))[0];
}

before(async () => {
  assert.equal(local.connection.host, '127.0.0.1');
  assert.equal(local.connection.database, 'jarvis_dev');
  admin = knex(local);
  await admin.raw('create schema ??', [schema]);
  db = knex({ ...local, searchPath: [schema], migrations: { ...local.migrations, schemaName: schema } });
  assert.ok((await db.migrate.latest())[1].includes('202612050011_v1_production.cjs'));
  app = await createApp(db, config, true, new MockProvider());
  await app.listen(0, '127.0.0.1');
  origin = await app.getUrl();
  ranking = app.get(RadarRanking);
  const signup = await call('/auth/register', 'POST', {
    email: 'jarvis-v1@example.test', password: 'isolated-test-password', displayName: 'V1 Tester',
  });
  assert.equal(signup.status, 201);
  user = await signup.json();
  assert.equal((await mine('/profile/onboarding', 'POST', {
    displayName: 'V1 Tester', timezone: 'UTC', language: 'English', interests: ['Sailing'], goals: [],
  })).status, 200);
  [source] = await db('jarvis_sources').insert({
    name: 'Sailing Journal', endpoint_url: 'https://fixture.example/feed', endpoint_host: 'fixture.example',
    connector: 'rss', topics: ['sailing'], poll_interval_seconds: 3600, last_successful_poll_at: new Date(),
    next_poll_at: new Date(Date.now() + day),
  }).returning('*');
});

after(async () => {
  await app?.close();
  await db?.destroy();
  if (admin) {
    try { await admin.raw('drop schema if exists ?? cascade', [schema]); }
    finally { await admin.destroy(); }
  }
});

test('hosted workers require scoped dispatch and disable timer configurations', async () => {
  assert.throws(() => readConfig({ ...env, VERCEL: '1' }), /Mock services/);
  const hosted = readConfig({ ...env, JARVIS_AI_MODE: 'disabled', JARVIS_AI_ROUTES_JSON: '{}', VERCEL: '1', JARVIS_DISCOVERY_SCHEDULER: 'true', JARVIS_RADAR_SCHEDULER: 'true',
    JARVIS_TOPIC_SCHEDULER: 'true', JARVIS_PROACTIVE_SCHEDULER: 'true' });
  assert.ok(hosted.serverless);
  for (const module of ['discovery', 'radar', 'topics', 'proactive']) assert.equal(hosted[module].enabled, false);
  assert.equal(readConfig({ JARVIS_JWT_SECRET: env.JARVIS_JWT_SECRET }).radar.aiEnabled, false);
  assert.equal((await mine('/internal/jobs/discovery', 'POST')).status, 401);
  assert.equal((await call('/internal/jobs/discovery', 'POST', {}, signed('topics'))).status, 401);
  assert.equal((await call('/internal/jobs/discovery', 'POST', {}, signed('discovery', 1_700_000_000))).status, 401);
  const replies = await Promise.all([1, 2].map(() => call('/internal/jobs/discovery', 'POST', {}, signed('discovery'))));
  for (const response of replies) {
    assert.equal(response.status, 200);
    assert.deepEqual((await response.json()).outcomes, []);
  }
  const diagnostic = await call('/internal/diagnostics', 'GET', undefined, { Authorization: 'Bearer ' + cronSecret });
  assert.equal(diagnostic.status, 200);
  assert.equal((await diagnostic.json()).cleanupDryRun.dry_run, true);
});

test('topic discovery immediately resolves and reuses existing coverage without search', async () => {
  await article('first');
  await mine('/preferences', 'PATCH', { privacy: { sourceDiscoveryConsent: true, radarAiConsent: true } });
  const watch = await (await mine('/radar/watchlists', 'POST', { topic: 'Sailing', priority: 4 })).json();
  assert.equal((await mine('/topics/watchlists/' + watch.id + '/discover', 'POST', { publicLabel: 'Sailing' })).status, 400);
  const result = await mine('/topics/watchlists/' + watch.id + '/discover', 'POST', { publicLabel: 'Sailing', confirmedPublic: true });
  assert.equal(result.status, 202);
  const details = await result.json();
  assert.equal(details.coverage, 'covered');
  assert.equal(details.ready, true);
  assert.equal((await db('jarvis_web_search_usage')).length, 0);
  assert.equal((await db('jarvis_token_usage')).length, 0);
  assert.equal((await db('jarvis_topics').where({ name: 'Sailing' })).length, 1);
  const replay = await mine('/topics/watchlists/' + watch.id + '/discover', 'POST', { publicLabel: 'Sailing', confirmedPublic: true });
  assert.equal((await replay.json()).ready, true);
  assert.equal((await db('jarvis_topic_sources')).length, 1);
});

test('an interrupted topic lease is re-claimed and resolved once across overlapping workers', async () => {
  const watch = await (await mine('/radar/watchlists', 'POST', { topic: 'Ceramics', priority: 3 })).json();
  const catalog = app.get(TopicCatalog);
  await catalog.nominate(user.userId, watch.id, 'Ceramics');
  const key = resolutionKey('Ceramics');
  await db('jarvis_topic_jobs').where({ key }).update({
    state: 'running', lease_token: randomUUID(), lease_until: new Date(Date.now() - 1000),
  });
  const make = () => new TopicWorker(db, config, null, app.get(BrainService), catalog);
  const outcomes = await Promise.all([make().runOne(active(), key), make().runOne(active(), key)]);
  assert.deepEqual(outcomes.map(item => item.state).sort(), ['idle', 'resolved']);
  assert.equal((await db('jarvis_topics').where({ name: 'Ceramics' })).length, 1);
  assert.match(JSON.stringify(await db('jarvis_topic_jobs').where({ key }).first('history')), /lease_expired/);
});

test('deadline interruption retains the search checkpoint and resumes feed review without another search', async () => {
  const watch = await (await mine('/radar/watchlists', 'POST', { topic: 'Wildlife', priority: 3 })).json();
  const catalog = app.get(TopicCatalog);
  const { key } = await catalog.nominate(user.userId, watch.id, 'Wildlife');
  const cancel = new AbortController();
  const endpoint = 'https://wildlife.example.com/rss.xml';
  let searches = 0;
  let fetches = 0;
  const transport = {
    search: { kind: 'mock', search: async () => { searches++; return [endpoint]; } },
    feed: { fetch: async () => {
      if (++fetches === 1) cancel.abort();
      return { url: new URL(endpoint), status: 200, etag: null, lastModified: null,
        body: '<rss version="2.0"><channel><title>Wildlife Bulletin</title><description>Wildlife news</description>' +
          '<item><title>Wildlife photography</title><link>https://wildlife.example.com/news</link></item></channel></rss>' };
    } },
    publisher: { publisherHome: async () => assert.fail('The search fixture points directly to a feed.') },
  };
  const scoped = readConfig({ ...env, JARVIS_DISCOVERY_HOST_GAP_MS: '1000' });
  const worker = new TopicWorker(db, scoped, transport, app.get(BrainService), catalog);
  const resolved = await worker.runOne(active(), key);
  assert.equal(resolved.state, 'resolved');
  const coverage = 'topic:' + resolved.topicId;
  assert.equal((await worker.runOne(cancel.signal, coverage)).state, 'pending');
  const pending = await db('jarvis_topic_jobs').where({ key: coverage }).first();
  assert.equal(pending.failures, 0);
  assert.equal(pending.lease_token, null);
  assert.equal((await worker.runOne(active(), coverage)).state, 'review');
  const details = await catalog.details(user.userId, watch.id);
  assert.equal(details.ready, false);
  assert.equal(details.pendingReviews, 1);
  assert.equal(searches, 1);
  assert.equal(fetches, 2);
  assert.equal((await db('jarvis_web_search_usage').where({ topic_id: resolved.topicId, status: 'complete' })).length, 1);
  assert.equal(await db('jarvis_sources').where({ endpoint_url: endpoint }).first(), undefined);
});

test('an approved new feed is collected inline and later polls follow the hourly schedule', async () => {
  const watch = await (await mine('/radar/watchlists', 'POST', { topic: 'Floriculture', priority: 4 })).json();
  const endpoint = 'https://floriculture.example.com/rss.xml';
  const scoped = readConfig({ ...env, JARVIS_DISCOVERY_HOST_GAP_MS: '1000', JARVIS_TOPIC_TRUSTED_HOSTS: 'floriculture.example.com' });
  let searches = 0;
  let fetches = 0;
  const transport = {
    search: { kind: 'mock', search: async () => { searches++; return [endpoint]; } },
    feed: { fetch: async url => {
      assert.equal(url, endpoint);
      fetches++;
      return { url: new URL(url), status: 200, etag: null, lastModified: null,
        body: '<rss version="2.0"><channel><title>Floriculture Journal</title><description>Floriculture news</description>' +
          '<item><title>Floriculture for beginners</title><link>https://floriculture.example.com/news</link></item></channel></rss>' };
    } },
    publisher: { publisherHome: async () => assert.fail('The search fixture points directly to a feed.') },
  };
  const catalog = app.get(TopicCatalog);
  const worker = new TopicWorker(db, scoped, transport, app.get(BrainService), catalog);
  const poller = new DiscoveryPoller(db, scoped.discovery, transport.feed);
  const controller = new TopicController(catalog, worker, new TopicCollection(db, scoped, poller, ranking), scoped);
  const discover = () => controller.discover({ identity: { userId: user.userId } }, watch.id,
    { publicLabel: 'Floriculture', confirmedPublic: true }, new EventEmitter());
  const inline = await discover();
  assert.equal(inline.coverage, 'covered');
  assert.equal(inline.ready, true);
  assert.equal((await discover()).ready, true);
  assert.equal(searches, 1);
  assert.equal(fetches, 2);
  const registered = await db('jarvis_sources').where({ endpoint_url: endpoint }).first();
  assert.equal((await db('jarvis_articles').where({ source_id: registered.id })).length, 1);
  assert.equal((await db('jarvis_feed as f').join('jarvis_articles as a', 'a.id', 'f.article_id')
    .where({ 'f.user_id': user.userId, 'a.source_id': registered.id })).length, 1);

  await db('jarvis_sources').where({ id: registered.id }).update({ last_poll_at: new Date(0), next_poll_at: new Date(0) });
  assert.equal((await poller.runCycle(active(), undefined, { retainLogs: false, hourly: true }))[0].outcome, 'success');
  const scheduled = await db('jarvis_sources').where({ id: registered.id }).first('next_poll_at');
  assert.equal(+scheduled.next_poll_at % 3_600_000, 0);
  assert.ok(+scheduled.next_poll_at > Date.now());
  assert.deepEqual(await poller.runCycle(active(), undefined, { retainLogs: false, hourly: true }), []);
  assert.equal(fetches, 3);
  assert.equal(searches, 1);
  assert.equal((await db('jarvis_token_usage')).length, 0);
});

test('hourly local ranking uses no AI and advanced ranking has an independent daily cap', async () => {
  const due = fields => db('jarvis_radar_state').where({ user_id: user.userId }).update(fields);
  for (let i = 0; i < 9; i++) {
    await due({ next_run_at: new Date(0) });
    assert.equal((await ranking.runOne(active(), user.userId, 'local')).calls, 0);
  }
  assert.equal((await db('jarvis_token_usage')).length, 0);
  assert.equal((await ranking.runOne(active(), user.userId, 'advanced')).calls, 1);
  await article('new-advanced-candidate');
  await due({ next_ai_at: new Date(0), next_run_at: new Date(0) });
  assert.equal((await ranking.runOne(active(), user.userId, 'advanced')).outcome, 'idle');
  assert.equal((await ranking.runOne(active(), user.userId, 'local')).calls, 0);
  assert.equal((await db('jarvis_token_usage').where({ purpose: 'radar_scoring' })).length, 1);
});

test('only a verified source can update article metadata, and prune protects saved and referenced articles', async () => {
  const now = new Date();
  const item = { canonicalUrl: 'https://fixture.example/corrected', externalId: 'corrected', title: 'Original', excerpt: 'Excerpt',
    content: null, author: null, image: null, topics: [], language: 'en', publishedAt: now };
  const write = (value, feed = source) => db.transaction(tx => storeArticles(tx, feed, [value], now));
  await write(item);
  const [secondary] = await db('jarvis_sources').insert({
    name: 'Other Journal', endpoint_url: 'https://other.example/feed', endpoint_host: 'other.example',
    connector: 'rss', poll_interval_seconds: 3600,
  }).returning('*');
  await write({ ...item, title: 'Copied title' }, secondary);
  assert.equal((await db('jarvis_articles').where({ canonical_url: item.canonicalUrl }).first()).title, 'Original');
  await write({ ...item, title: 'Correction' });
  assert.equal((await db('jarvis_articles').where({ canonical_url: item.canonicalUrl }).first()).title, 'Correction');

  const undated = { ...item, canonicalUrl: 'https://fixture.example/undated', externalId: 'undated', publishedAt: null };
  await db.transaction(tx => storeArticles(tx, source, [undated], new Date(+now - 10 * day)));
  const [saved, briefed, related, evidence, removed] = await Promise.all(['saved', 'briefed', 'related', 'evidence', 'removed'].map(label => article(label, 10)));
  await db('jarvis_feedback').insert({ user_id: user.userId, article_id: saved.id, bookmarked_at: now });
  const date = now.toISOString().slice(0, 10);
  await db('jarvis_briefings').insert({ user_id: user.userId, kind: 'manual', local_date: date, timezone: 'UTC', policy: 'test',
    status: 'ready', expires_at: new Date(+now + day), content: { articles: [{ id: briefed.id, excerpt: 'Excerpt' }] } });
  await db('jarvis_notifications').insert([
    { user_id: user.userId, kind: 'radar', local_date: date, event_key: 'keep-radar', title: 'Test', body: 'Test',
      expires_at: new Date(+now + day), article_id: briefed.id, related_articles: [related.id] },
    { user_id: user.userId, kind: 'insight', local_date: date, event_key: 'keep-insight', title: 'Test', body: 'Test',
      expires_at: new Date(+now + day), evidence: { kind: 'watchlist', id: randomUUID(), articleId: evidence.id } },
  ]);
  const nullMode = await db.raw('select jarvis_cleanup(null, 100) as result');
  assert.equal(nullMode.rows[0].result, null);
  assert.ok(await db('jarvis_articles').where({ id: removed.id }).first());
  const dryRun = await db.raw('select jarvis_cleanup(true, 100) as result');
  assert.equal(dryRun.rows[0].result.jarvis_articles, 2);
  assert.ok(await db('jarvis_articles').where({ id: removed.id }).first());
  const cleanup = await db.raw('select jarvis_cleanup(false, 100) as result');
  assert.equal(cleanup.rows[0].result.jarvis_articles, 2);
  assert.ok(await db('jarvis_article_tombstones').whereIn('identity_key', removed.identity_keys).first());
  assert.equal((await db('jarvis_articles').whereIn('id', [saved.id, briefed.id, related.id, evidence.id])).length, 4);
  await write({ ...item, canonicalUrl: removed.canonical_url, publishedAt: new Date(+now - 10 * day) });
  assert.equal(await db('jarvis_articles').where({ canonical_url: removed.canonical_url }).first(), undefined);
  await write(undated);
  assert.equal(await db('jarvis_articles').where({ canonical_url: undated.canonicalUrl }).first(), undefined);
});

test('personal time follows the current IANA timezone and transient briefing failure retries the daily row', async () => {
  const now = new Date(Date.now() + day);
  now.setUTCHours(14, 0, 0, 0);
  await mine('/profile', 'PATCH', { timezone: 'Asia/Jakarta' });
  await mine('/preferences', 'PATCH', { notifications: { briefing: true, briefingTime: '05:23', skipQuietBriefing: false } });
  const profile = await (await mine('/profile')).json();
  assert.equal(profile.timezone, 'Asia/Jakarta');
  assert.equal((await (await mine('/briefings/latest')).json()).briefingLocalTime, '05:23');
  await db.raw("alter table jarvis_notifications add constraint fixture_failure check (kind <> 'briefing') not valid");
  const engine = app.get(ProactiveEngine);
  try {
    assert.equal(await engine.runOne('briefings', active(), now, user.userId), 'failed');
  } finally {
    await db.raw('alter table jarvis_notifications drop constraint fixture_failure');
  }
  const [first] = await db('jarvis_briefings').where({ user_id: user.userId, kind: 'daily' });
  assert.equal(first.status, 'queued');
  const outcomes = await Promise.all([1, 2].map(() => engine.runOne('briefings', active(), new Date(+now + 10 * 60_000), user.userId)));
  assert.deepEqual(outcomes.sort(), ['idle', 'ready']);
  const rows = await db('jarvis_briefings').where({ user_id: user.userId, kind: 'daily' });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].request_id, first.request_id);
  assert.equal(rows[0].generation_attempts, 2);
  assert.equal((await db('jarvis_notifications').where({ user_id: user.userId, kind: 'briefing' })).length, 1);
});

test('personalized onboarding keeps public coverage shared and resolves each account’s Radar, context and briefing', async () => {
  const { createTopic } = require('../dist/topics/catalog');
  const { ContextService } = require('../dist/assistant/context');
  const now = new Date();
  const examples = [
    { tag: 'reliability', occupation: 'Platform Engineer', topics: ['Database Reliability'], alias: 'Database Ops',
      interest: 'Database', goal: 'Learn database reliability', title: 'Database Reliability after a failover', memory: 'I prefer short database troubleshooting examples.' },
    { tag: 'wildlife', occupation: 'Field Photographer', topics: ['Wildlife Photography'], alias: 'Wildlife Photos',
      interest: 'Photography', goal: 'Build a wildlife photography portfolio', title: 'Wildlife Photography in early spring', memory: 'I prefer quiet wildlife hides for photography.' },
  ];
  for (const fixture of examples) {
    const { topics: [name], tag, title, alias } = fixture;
    fixture.topicId = await db.transaction(tx => createTopic(tx, name));
    await db('jarvis_topic_aliases').insert({ normalized_alias: alias.toLowerCase(), label: alias, topic_id: fixture.topicId, origin: 'operator' });
    const [provider] = await db('jarvis_sources').insert({
      name: title + ' Journal', endpoint_host: `${tag}.example.com`, endpoint_url: `https://${tag}.example.com/rss.xml`,
      connector: 'rss', topics: [name.toLowerCase()], poll_interval_seconds: 3600, next_poll_at: new Date(+now + day),
    }).returning('id');
    await db('jarvis_topic_sources').insert({
      topic_id: fixture.topicId, source_id: provider.id, origin: 'operator', status: 'active', facets: [name], score: 95, evidence: [name], validated_at: now,
    });
    [fixture.article] = await db('jarvis_articles').insert({
      source_id: provider.id, canonical_url: `https://${tag}.example.com/first`, title, excerpt: title + ' with examples.',
      topics: [name.toLowerCase()], published_at: now, fetched_at: now, attribution_ids: [provider.id],
      identity_keys: [randomBytes(32).toString('hex')],
    }).returning('*');
    const registered = await call('/auth/register', 'POST', {
      email: `${tag}-journey@example.test`, password: 'isolated-test-password', displayName: tag,
    });
    assert.equal(registered.status, 201);
    fixture.user = await registered.json();
    fixture.http = (path, method, data) => call(path, method, data, { Authorization: 'Bearer ' + fixture.user.accessToken });
  }
  const context = app.get(ContextService);
  const ledgerBefore = (await db('jarvis_token_usage')).length;
  const searchesBefore = (await db('jarvis_web_search_usage')).length;
  for (const fixture of examples) {
    const [name] = fixture.topics;
    const profileDraft = { occupation: fixture.occupation, interests: [fixture.interest], goals: [fixture.goal] };
    const suggested = await fixture.http('/topics/suggestions', 'POST', profileDraft);
    assert.equal(suggested.status, 200);
    assert.ok((await suggested.json()).some(topic => topic.name === name));
    const onboarding = { ...profileDraft, displayName: fixture.tag, language: 'English', timezone: 'UTC',
      watchlist: [fixture.alias, name, 'Private field notes'] };
    const created = await fixture.http('/profile/onboarding', 'POST', onboarding);
    assert.equal(created.status, 200);
    assert.equal((await created.json()).occupation, fixture.occupation);
    assert.equal((await fixture.http('/profile/onboarding', 'POST', { ...onboarding, watchlist: ['Retried payload'] })).status, 200);
    const watches = await db('jarvis_watchlists').where({ user_id: fixture.user.userId }).orderBy('topic');
    assert.equal(watches.length, 2);
    fixture.watches = watches;
    const canonical = watches.find(watch => watch.topic_id);
    assert.equal(canonical.topic_id, fixture.topicId);
    const watchlist = await (await fixture.http('/radar/watchlists')).json();
    assert.equal(watchlist.find(watch => watch.id === canonical.id).hasMappedSources, true);
    assert.equal(watchlist.find(watch => watch.id !== canonical.id).hasMappedSources, false);
    const privateTopic = watches.find(watch => !watch.topic_id);
    assert.equal(privateTopic.topic, 'Private field notes');
    assert.equal(privateTopic.discovery_key, null);
    const coverage = await (await fixture.http('/topics/watchlists/' + canonical.id)).json();
    assert.equal(coverage.ready, true);
    assert.equal((await (await fixture.http('/radar/watchlists/' + canonical.id + '/articles')).json()).items[0].id, fixture.article.id);
    assert.deepEqual((await (await fixture.http('/radar/feed')).json()).items.map(item => item.id), [fixture.article.id]);
    assert.equal((await fixture.http('/topics/watchlists/' + privateTopic.id + '/discover', 'POST', {
      publicLabel: privateTopic.topic, confirmedPublic: true,
    })).status, 409);
    const saved = await fixture.http('/memories', 'POST', { content: fixture.memory, kind: 'preference' });
    assert.equal(saved.status, 201);
    const relevant = await context.retrieve(fixture.user.userId, `${name} and my role`);
    assert.ok(relevant.some(item => item.source === 'profile' && item.text === fixture.occupation));
    assert.ok(relevant.some(item => item.source === 'watchlist' && item.text === name));
    assert.ok(relevant.some(item => item.source === 'memory' && item.text === fixture.memory));
  }
  assert.equal((await db('jarvis_token_usage')).length, ledgerBefore);
  assert.equal((await db('jarvis_web_search_usage')).length, searchesBefore);
  const [reliability, wildlife] = examples;
  const other = wildlife.watches.find(watch => watch.topic_id);
  assert.equal((await reliability.http('/topics/watchlists/' + other.id + '/collect', 'POST')).status, 404);

  for (const fixture of examples) {
    const chat = await (await fixture.http('/conversations', 'POST', {})).json();
    const query = 'What’s new on Radar about ' + fixture.topics[0] + '?';
    const assembled = await context.forChat(fixture.user.userId, chat.id, { body: query, sequence: 1 }, 8000);
    assert.ok(assembled.sources.includes('radar'));
    assert.ok(JSON.stringify(assembled.messages).includes(fixture.article.canonical_url));
    const stranger = examples.find(item => item.tag !== fixture.tag);
    assert.ok(!JSON.stringify(assembled.messages).includes(stranger.article.canonical_url));
    const chatReply = await fixture.http('/ai/chat', 'POST', { conversationId: chat.id, requestId: randomUUID(), message: query });
    assert.equal(chatReply.status, 200);
    const streamed = await chatReply.text();
    assert.match(streamed, /"radar"/);
    assert.match(streamed, /"done"/);
    assert.ok((await (await fixture.http('/conversations/' + chat.id)).json()).turns[0].response);

    await fixture.http('/preferences', 'PATCH', { notifications: { briefing: true }, privacy: { automaticMemory: false } });
    const morning = new Date(now.getTime() + day);
    morning.setUTCHours(8, 0, 0, 0);
    assert.equal(await app.get(ProactiveEngine).runOne('briefings', active(), morning, fixture.user.userId), 'ready');
    const [brief] = await db('jarvis_briefings').where({ user_id: fixture.user.userId, kind: 'daily' });
    assert.equal(brief.method, 'local');
    const detail = await (await fixture.http('/briefings/' + brief.id)).json();
    assert.deepEqual(detail.articles.map(item => item.id), [fixture.article.id]);
    await fixture.http('/profile', 'PATCH', { occupation: 'Independent Consultant' });
    const updated = await context.retrieve(fixture.user.userId, 'Help me improve skills for my role.');
    assert.ok(updated.some(item => item.source === 'profile' && item.text === 'Independent Consultant'));
    await fixture.http('/preferences', 'PATCH', { privacy: { personalization: false } });
    assert.deepEqual((await context.forChat(fixture.user.userId, chat.id, { body: query, sequence: 3 }, 8000)).sources, []);
    assert.deepEqual((await (await fixture.http('/radar/feed')).json()).items, []);
    assert.deepEqual((await (await fixture.http('/topics/suggestions', 'POST', {
      occupation: fixture.occupation, interests: [fixture.interest], goals: [fixture.goal],
    })).json()), []);
  }
});
