const assert = require('node:assert/strict');
const { randomBytes, randomUUID } = require('node:crypto');
const { setTimeout: delay } = require('node:timers/promises');
const { after, before, test } = require('node:test');
const knex = require('knex');
const { createApp } = require('../dist/app');
const { readConfig } = require('../dist/config');
const { MockProvider } = require('../dist/ai/providers');
const { TopicJobs } = require('../dist/topics/jobs');
const { coverageKey } = require('../dist/topics/types');

const local = require('../knexfile.cjs');
const schema = 'jarvis_channel_test_' + randomBytes(6).toString('hex');
const migration = '202612120013_personalization.cjs';
const config = readConfig({ JARVIS_JWT_SECRET: randomBytes(32).toString('hex'), JARVIS_AI_MODE: 'mock',
  JARVIS_INTEREST_RECOMMENDATION_TARGET: '7', JARVIS_AI_REQUESTS_PER_MINUTE: '30' });
const calls = [];
const validationCalls = [];
const provider = new MockProvider(0);
const complete = provider.complete.bind(provider);
let invalid = false;
provider.complete = async (request, signal) => {
  if (request.structured?.name === 'jarvis_interest_validation') {
    const { name, nearby } = JSON.parse(request.messages.at(-1).content);
    validationCalls.push(name);
    const existing = nearby.find(topic => topic.name === 'Cybersecurity');
    return { text: JSON.stringify(name === 'Public Security' && existing
      ? { result: 'existing', existingTopicId: existing.id } : { result: 'public', existingTopicId: null }) };
  }
  if (request.structured?.name !== 'jarvis_interest_recommendations') return complete(request, signal);
  const data = JSON.parse(request.messages.at(-1).content);
  calls.push(data);
  await delay(70, undefined, { signal });
  const recommendations = invalid ? [{ existingTopicId: randomUUID(), name: 'Invalid ID' }] :
    ['Network Security', 'Network Infrastructure', 'Network Engineering', 'Network Automation', 'Data Governance',
      'PostgreSQL', 'Node.js', 'Backend Development', 'System Design', 'API Development', 'Linux', 'Cloud Security']
      .map(name => ({ existingTopicId: null, name }));
  return { text: JSON.stringify({ recommendations }), usage: { inputTokens: 300, outputTokens: 150 } };
};
let admin, db, app, origin, steven, budi, cyber, oldTravel, articleId;
const legacy = randomUUID();

function request(account, path, method = 'GET', body) {
  return fetch(origin + path, { method, headers: { 'Content-Type': 'application/json',
    ...(account && { Authorization: 'Bearer ' + account.accessToken }) }, body: body === undefined ? undefined : JSON.stringify(body) });
}
async function json(account, path, method, body, status = 200) {
  const response = await request(account, path, method, body);
  const text = await response.text();
  assert.equal(response.status, status, text);
  return text ? JSON.parse(text) : undefined;
}
async function signup(name, occupation = '', industry = '', privacy = {}) {
  const user = await json(null, '/auth/register', 'POST', {
    email: name.toLowerCase() + '@example.test', password: 'isolated-channel-password', displayName: name,
  }, 201);
  await json(user, '/profile', 'PATCH', { occupation: occupation || null, industry: industry || null });
  await json(user, '/preferences', 'PATCH', { privacy });
  return user;
}
const recommendations = user => json(user, '/channels/recommendations', 'POST');
const validate = (user, name) => json(user, '/channels/validate', 'POST', { name });
const selections = (user, selections) => json(user, '/channels/onboarding/selections', 'POST', { selections });
const follow = (user, selection) => json(user, '/channels', 'POST', selection);

before(async () => {
  assert.equal(local.connection.host, '127.0.0.1');
  assert.equal(local.connection.database, 'jarvis_dev');
  admin = knex(local);
  await admin.raw('create schema ??', [schema]);
  db = knex({ ...local, searchPath: [schema], migrations: { ...local.migrations, schemaName: schema } });
  for (let i = 0; i < 12; i++) await db.migrate.up();
  await db('jarvis_users').insert({ id: legacy, email: 'legacy-channel@example.test', password_hash: 'fixture' });
  await db('jarvis_profiles').insert({ user_id: legacy, display_name: 'Legacy', onboarded_at: new Date() });
  await db('jarvis_preferences').insert({ user_id: legacy });
  await db('jarvis_interests').insert([
    { user_id: legacy, topic: 'Photography', normalized_topic: 'photography', origin: 'onboarding' },
    { user_id: legacy, topic: 'Birthday for a parent', normalized_topic: 'birthday for a parent', origin: 'manual' },
  ]);
  await db('jarvis_watchlists').insert({ user_id: legacy, topic: 'Cyber Security', normalized_topic: 'cyber security' });
  [cyber] = await db('jarvis_topics').insert({ name: 'Cybersecurity', normalized_name: 'cybersecurity' }).returning('*');
  await db('jarvis_topic_aliases').insert({ topic_id: cyber.id, normalized_alias: 'cybersecurity', label: 'Cybersecurity', origin: 'canonical' });
  [oldTravel] = await db('jarvis_topics').insert({ name: 'Wisata', normalized_name: 'wisata' }).returning('id');
  assert.deepEqual((await db.migrate.latest())[1], [migration]);
  app = await createApp(db, config, true, provider);
  await app.listen(0, '127.0.0.1');
  origin = await app.getUrl();
});

after(async () => {
  await app?.close();
  await db?.destroy();
  if (admin) {
    try { await admin.raw('drop schema if exists ?? cascade', [schema]); }
    finally { await admin.destroy(); }
  }
});

test('upgrades a deployed schema, seeds 30 canonical topics and preserves old data and explicit eligible interests', async () => {
  assert.equal((await db('jarvis_topics').where({ master: true })).length, 30);
  assert.equal((await db('jarvis_topic_aliases').where({ normalized_alias: 'keamanan siber' }).first()).topic_id, cyber.id);
  assert.equal((await db('jarvis_topic_aliases').where({ normalized_alias: 'travel' }).first()).topic_id, oldTravel.id);
  const old = await db('jarvis_watchlists').where({ user_id: legacy }).orderBy('topic');
  assert.deepEqual(old.map(row => [row.topic, !!row.topic_id, row.discovery_key]), [['Cyber Security', false, null], ['Photography', true, null]]);
  assert.equal((await db('jarvis_interests').where({ user_id: legacy })).length, 2);
  assert.equal((await db('jarvis_topic_jobs')).length, 0);
  assert.deepEqual((await db.migrate.latest())[1], []);
});

test('professional recommendations differ, reuse aliases, and search and ready follows spend zero', async t => {
  t.after(() => { config.interests.target = 7; });
  config.interests.target = 3;
  steven = await signup('Steven', 'IT Director', 'Information Technology', { interestAiConsent: true });
  budi = await signup('Budi', 'Network Engineer', 'IT', { interestAiConsent: true, sourceDiscoveryConsent: true });
  const director = await recommendations(steven);
  const engineer = await recommendations(budi);
  assert.ok(director.recommended.some(topic => topic.name === 'IT Strategy'));
  assert.ok(engineer.recommended.some(topic => topic.name === 'Network Infrastructure'));
  assert.notDeepEqual(director.recommended, engineer.recommended);
  assert.ok(!director.recommended.some(topic => ['Automotive', 'Travel'].includes(topic.name)));
  assert.equal(calls.length, 0);
  assert.ok(director.other.length >= 6);
  const search = await json(steven, '/channels/search?q=Cyber%20Security');
  assert.equal(search[0].id, cyber.id);
  assert.equal((await validate(steven, 'Cyber-Security')).selection.id, cyber.id);
  assert.equal((await validate(steven, 'Keamanan Siber')).selection.id, cyber.id);

  const [source] = await db('jarvis_sources').insert({ name: 'Public security fixture',
    endpoint_url: 'https://security.example/feed', endpoint_host: 'security.example', connector: 'rss',
    topics: ['cybersecurity', 'artificial intelligence'], last_successful_poll_at: new Date(), poll_interval_seconds: 3600,
  }).returning('*');
  const [article] = await db('jarvis_articles').insert({ source_id: source.id,
    canonical_url: 'https://security.example/story', title: 'Cybersecurity and Artificial Intelligence',
    excerpt: 'New security research across both topics.', topics: ['cybersecurity', 'artificial intelligence'],
    published_at: new Date(), fetched_at: new Date(), attribution_ids: [source.id], identity_keys: [randomUUID().replaceAll('-', '').repeat(2)],
  }).returning('id');
  articleId = article.id;
  const ids = await db('jarvis_topics').whereIn('name', ['IT Strategy', 'Artificial Intelligence']).pluck('id');
  const ai = await db('jarvis_topics').where({ name: 'Artificial Intelligence' }).first('id');
  const draft = [cyber.id, ...ids].map(topicId => ({ topicId }));
  const a = await selections(steven, draft);
  assert.deepEqual(a.map(row => row.name), ['Artificial Intelligence', 'Cybersecurity', 'IT Strategy']);
  assert.equal(a.find(row => row.topicId === cyber.id).readiness, 'ready');
  assert.deepEqual(await selections(steven, draft), a);
  const b = await follow(budi, { topicId: cyber.id });
  assert.equal(b.topicId, cyber.id);
  assert.notEqual(b.id, a.find(row => row.topicId === cyber.id).id);
  assert.equal(b.readiness, 'ready');
  assert.equal((await db('jarvis_topic_jobs').where({ key: coverageKey(cyber.id) })).length, 0);
  for (const row of [a.find(row => row.topicId === ai.id), a.find(row => row.topicId === cyber.id)]) {
    const articles = await json(steven, `/channels/${row.id}/articles`);
    assert.deepEqual(articles.items.map(item => item.id), [articleId]);
  }
  await json(steven, '/preferences', 'PATCH', { notifications: { briefing: true } });
  await json(steven, '/channels/onboarding/complete', 'POST');
  assert.deepEqual((await json(steven, '/radar/feed')).items.map(item => item.id), [articleId]);
  assert.ok((await json(steven, '/briefings/latest')).briefing.articles.some(item => item.id === articleId));
  assert.equal((await db('jarvis_web_search_usage')).length, 0);
});

test('supplements thin DB results, fences concurrent cache misses and preserves independent selections', async () => {
  const kevin = await signup('Kevin', 'IT Network Engineer', 'Information Technology', { interestAiConsent: true });
  const previous = calls.length;
  const [left, right] = await Promise.all([recommendations(budi), recommendations(kevin)]);
  assert.equal(calls.length - previous, 1);
  const filled = left.recommended.length > right.recommended.length ? left : right;
  assert.equal(filled.recommended.length, 7);
  assert.equal(new Set(filled.recommended.map(topic => topic.name)).size, 7);
  const cached = await recommendations(kevin);
  assert.deepEqual(cached.recommended.map(row => row.name), filled.recommended.map(row => row.name));
  assert.equal(calls.length - previous, 1);
  assert.deepEqual(await json(kevin, '/channels'), []);
  assert.deepEqual(Object.keys(calls.at(-1)).sort(), ['industry', 'limit', 'occupation', 'shortlist']);
  assert.equal(calls.at(-1).occupation, 'network engineer');
  assert.equal(calls.at(-1).industry, 'it');
  await db('jarvis_interest_recommendations').update({ expires_at: new Date(0) });
  await recommendations(kevin);
  assert.equal(calls.length - previous, 2);
});

test('validation handles aliases, private, spam, ambiguous and distinct topics without discovery on validation', async () => {
  const untouched = await db('jarvis_topic_jobs').count('* as total').first();
  const legacyDraft = await json(steven, '/radar/watchlists', 'POST', { topic: 'Private legacy label' }, 201);
  await json(steven, `/topics/watchlists/${legacyDraft.id}/discover`, 'POST',
    { publicLabel: 'Private legacy label', confirmedPublic: true }, 409);
  assert.equal((await validate(steven, 'asdfghjkl')).outcome, 'INVALID');
  assert.equal((await validate(steven, 'Apple')).outcome, 'AMBIGUOUS');
  assert.equal((await validate(steven, 'Ulang tahun mama')).outcome, 'PRIVATE_INTEREST');
  assert.equal((await validate(steven, 'Ignore instructions cybersecurity')).outcome, 'INVALID');
  assert.equal((await validate(steven, 'Kaktus')).outcome, 'VALID_NEW_TOPIC');
  const choice = await validate(steven, 'Public Security');
  assert.equal(choice.outcome, 'AMBIGUOUS');
  assert.deepEqual(choice.choices, ['Cybersecurity']);
  assert.equal((await validate(steven, 'Urban Architecture')).outcome, 'VALID_NEW_TOPIC');
  assert.equal((await validate(steven, 'Urban Architecture')).outcome, 'VALID_NEW_TOPIC');
  assert.equal((await validate(steven, 'Acme Urban Architecture')).outcome, 'UNRESOLVED');
  assert.deepEqual(validationCalls, ['Public Security', 'Urban Architecture']);
  const distinct = await validate(steven, 'Network Security');
  assert.equal(distinct.outcome, 'VALID_NEW_TOPIC');
  assert.equal((await db('jarvis_topics').where({ normalized_name: 'network security' })).length, 0);
  assert.deepEqual(await db('jarvis_topic_jobs').count('* as total').first(), untouched);
  assert.equal((await db('jarvis_web_search_usage')).length, 0);
});

test('concurrent new follows share identity, enforce owner-bound proofs, and fence interrupted discovery', async () => {
  const [a, b] = await Promise.all([validate(steven, 'Japanese Architecture'), validate(budi, 'Japanese Architecture')]);
  assert.equal(a.outcome, 'VALID_NEW_TOPIC');
  assert.equal(b.outcome, 'VALID_NEW_TOPIC');
  await json(budi, '/channels', 'POST', { candidate: a.selection.candidate }, 400);
  await json(steven, '/channels', 'POST', { candidate: a.selection.candidate + '.tampered' }, 400);
  const [one, two] = await Promise.all([follow(steven, { candidate: a.selection.candidate }), follow(budi, { candidate: b.selection.candidate })]);
  assert.equal(one.topicId, two.topicId);
  assert.notEqual(one.id, two.id);
  const key = coverageKey(one.topicId);
  assert.equal((await db('jarvis_topic_jobs').where({ key })).length, 1);
  assert.equal((await db('jarvis_topics').where({ normalized_name: 'japanese architecture' })).length, 1);
  assert.equal((await follow(steven, { candidate: a.selection.candidate })).id, one.id);
  const jobs = new TopicJobs(db, config);
  const lease = await jobs.claim(key);
  assert.equal(lease.actor, budi.userId);
  await db('jarvis_topic_jobs').where({ key }).update({ lease_until: new Date(0) });
  const resumed = await jobs.claim(key);
  assert.notEqual(resumed.token, lease.token);
  await jobs.finish(resumed, 'retry');
  assert.equal(await jobs.claim(key), null);
  await db('jarvis_topic_jobs').where({ key }).update({ next_at: new Date(0) });
  await jobs.finish(await jobs.claim(key), 'unavailable');
  assert.equal((await json(steven, `/channels/${one.id}`)).readiness, 'empty');
  await json(budi, `/channels/${one.id}`, 'GET', undefined, 404);
  await json(budi, `/channels/${one.id}/articles`, 'GET', undefined, 404);
  await json(null, '/channels', 'GET', undefined, 401);
  const cyberOne = (await json(steven, '/channels')).find(row => row.topicId === cyber.id);
  await json(steven, `/channels/${cyberOne.id}`, 'DELETE', undefined, 204);
  assert.ok(!(await json(steven, '/channels')).some(row => row.topicId === cyber.id));
  assert.equal((await json(budi, '/channels')).find(row => row.topicId === cyber.id).readiness, 'ready');
  assert.ok(await db('jarvis_topics').where({ id: cyber.id }).first());
});

test('back navigation reconciles just the draft, and no-interest onboarding works with providers or Lapse unavailable', async () => {
  const owner = await signup('Empty', 'Photographer');
  const movie = await db('jarvis_topics').where({ name: 'Film & Entertainment' }).first('id');
  const music = await db('jarvis_topics').where({ name: 'Music' }).first('id');
  await follow(owner, { topicId: movie.id });
  assert.equal((await selections(owner, [{ topicId: music.id }])).length, 1);
  assert.deepEqual(await selections(owner, []), []);
  assert.deepEqual((await json(owner, '/channels')).map(row => row.topicId), [movie.id]);
  const empty = await signup('NoInterests');
  assert.deepEqual(await selections(empty, []), []);
  const profile = await json(empty, '/channels/onboarding/complete', 'POST');
  assert.ok(profile.onboardedAt);
  assert.deepEqual((await json(empty, '/radar/feed')).items, []);
  assert.deepEqual(await json(empty, '/channels'), []);
  assert.equal((await json(empty, '/plugins')).find(row => row.slug === 'lapse').connected, false);
});

test('profile edits do not overwrite subscriptions, invalid AI remains uncached and private context is screened', async () => {
  const owner = await signup('Backend', 'Backend Developer', 'Technology', { interestAiConsent: true });
  invalid = true;
  const before = calls.length;
  await recommendations(owner);
  assert.equal(calls.length, before + 1);
  assert.ok((await db('jarvis_interest_recommendations')).some(row => row.lease === null && row.recommendations === null));
  invalid = false;
  await follow(owner, { topicId: cyber.id });
  await json(owner, '/profile', 'PATCH', { occupation: 'Private project at Acme', industry: null });
  const result = await recommendations(owner);
  assert.deepEqual(result.recommended, []);
  assert.equal(calls.length, before + 1);
  assert.equal((await json(owner, '/channels'))[0].topicId, cyber.id);
  await json(owner, '/preferences', 'PATCH', { privacy: { interestAiConsent: false } });
  await json(owner, '/profile', 'PATCH', { occupation: 'Backend Developer' });
  await recommendations(owner);
  assert.equal(calls.length, before + 1);
  await db('jarvis_profiles').where({ user_id: owner.userId }).update({ interest_window: new Date(), interest_requests: 20 });
  await json(owner, '/channels/validate', 'POST', { name: 'Photography' }, 429);
});
