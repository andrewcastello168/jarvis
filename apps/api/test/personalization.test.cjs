const assert = require('node:assert/strict');
const { randomBytes, randomUUID } = require('node:crypto');
const { readFileSync } = require('node:fs');
const { resolve } = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { after, before, test } = require('node:test');
const knex = require('knex');
const { createApp } = require('../dist/app');
const { readConfig } = require('../dist/config');
const { MockProvider } = require('../dist/ai/providers');
const { TopicJobs, Fenced } = require('../dist/topics/jobs');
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
  assert.deepEqual((await db.migrate.latest())[1], [migration, '202612200014_backgrounds.cjs', '202612210015_management.cjs', '202612220016_v2.cjs', '202612230017_consumer.cjs', '202612240018_ai_routing.cjs', '202612250019_intelligence.cjs']);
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

const finish = (user, values = {}, status = 200) => json(user, '/channels/onboarding/complete', 'POST', {
  occupationStatus: 'student', occupation: 'Marine ecology and habitat restoration',
  timezone: 'America/New_York', timezoneAuto: false, briefing: true, briefingTime: '06:17',
  push: false, sourceDiscoveryConsent: true, selections: [], ...values,
}, status);
const batch = (user, occupation, exclude = []) => json(user, '/channels/recommendations', 'POST',
  { batch: true, occupation, occupationStatus: 'working', exclude });

test('hosted SQL checks all three queues on the migrated schema without dispatching network calls', async () => {
  const sql = readFileSync(resolve(__dirname, '../../../ops/supabase/cron.sql'), 'utf8');
  const guards = [...sql.matchAll(/select jarvis\.dispatch_v1_job\('([a-z]+)'\) where exists \(([\s\S]*?)\n  \)\n\$job\$/g)];
  assert.deepEqual(guards.map(match => match[1]), ['topics', 'proactive', 'notifications']);
  for (const [, , guard] of guards) {
    const result = await db.raw('select exists (' + guard.replaceAll('jarvis.jarvis_', 'jarvis_') + ') as due');
    assert.equal(typeof result.rows[0].due, 'boolean');
  }
});

test('background aliases, token prefixes and typos use public labels only, with manual text and a fixed IANA zone', async () => {
  const owner = await signup('BackgroundFixture');
  const start = calls.length;
  for (const query of ['soft eng', 'SWE', 'softw eng', 'sofware enginer']) {
    assert.equal((await json(owner, '/profile/backgrounds?q=' + encodeURIComponent(query)))[0], 'Software Engineer');
  }
  assert.deepEqual(await json(owner, '/profile/backgrounds?q=x'), []);
  await json(null, '/profile/backgrounds?q=SWE', 'GET', undefined, 401);
  const zones = await json(owner, '/profile/timezones');
  for (const zone of ['UTC', 'America/New_York', 'Asia/Kolkata', 'Europe/Kyiv']) assert.ok(zones.includes(zone), zone);
  assert.equal((await json(owner, '/preferences')).notifications.briefingTime, '07:00');
  await finish(owner, { timezone: '+05:30' }, 400);
  await finish(owner, { briefingTime: '24:01' }, 400);
  await finish(owner, {}, 400);
  const manual = await finish(owner, { briefing: false, push: true, selections: [{ topicId: cyber.id }],
    otherInterests: ['Photography', 'photography', 'Marine habitats'] });
  assert.deepEqual(manual.otherInterests, ['photography', 'Marine habitats']);
  assert.equal(manual.backgroundName, null);
  assert.equal((await json(owner, '/channels')).length, 1);
  assert.equal(manual.occupationStatus, 'student');
  assert.equal(manual.occupation, 'Marine ecology and habitat restoration');
  assert.equal(manual.timezoneAuto, false);
  const stale = await json(owner, '/profile', 'PATCH', { timezone: 'Europe/Paris', deviceSync: true });
  assert.equal(stale.timezone, 'America/New_York');
  assert.equal(stale.timezoneAuto, false);
  assert.equal((await finish(owner, { selections: [{ candidate: 'expired' }] })).timezone, 'America/New_York');
  assert.equal(manual.preferences.notifications.push, true);
  assert.equal((await json(owner, '/briefings/latest')).state, 'disabled');
  assert.deepEqual(await json(budi, '/profile/backgrounds?q=marine'), []);
  assert.equal(calls.length, start);
  assert.equal((await db('jarvis_profiles').where({ user_id: legacy }).first()).occupation_status, null);
});

test('hybrid batches deduplicate, preserve the catalog, honor consent and stop at five ledger admissions', async t => {
  const owner = await signup('HybridFixture', '', '', { interestAiConsent: true });
  const previous = config.interests.target;
  t.after(() => { config.interests.target = previous; });
  config.interests.target = readConfig({ JARVIS_JWT_SECRET: randomBytes(32).toString('hex') }).interests.target;
  const count = () => db('jarvis_topics').count('* as total').first();
  const before = await count();
  const initial = calls.length;
  // A master-data alias typed manually must get the same batch as the selected label.
  await db('jarvis_backgrounds').where({ name: 'Software Engineer' }).update({
    aliases: db.raw("array_append(aliases, 'SW Engineer')"),
  });
  const first = await batch(owner, 'SWE');
  assert.equal(calls.at(-1).occupation, 'software engineer');
  assert.equal(first.recommended.length, 10);
  assert.equal(first.followLimit, 30);
  assert.ok(first.recommended.some(row => row.name === 'Software Engineering' && row.id));
  assert.ok(first.recommended.some(row => row.candidate));
  const names = first.recommended.map(row => row.name);
  for (const role of ['Software Engineer', 'SW Engineer', 'Soft Eng']) {
    assert.deepEqual((await batch(owner, role)).recommended.map(row => row.name), names);
  }
  assert.equal(calls.length, initial + 1);
  const second = await batch(owner, 'Software Engineer', names);
  assert.equal(second.recommended.length, 10);
  assert.equal(new Set([...names, ...second.recommended.map(row => row.name)]).size, 20);
  assert.ok((await json(owner, '/channels/search?q=Film')).length);
  for (const job of ['Doctor', 'Teacher', 'Accountant', 'Data Scientist']) {
    assert.equal((await batch(owner, job)).recommended.length, 10);
  }
  assert.equal(calls.length, initial + 5);
  assert.equal((await db('jarvis_token_usage').where({ user_id: owner.userId, purpose: 'interest_recommendation' })).length, 5);
  assert.deepEqual(await count(), before);
  assert.deepEqual(await json(owner, '/channels'), []);
  assert.equal((await json(owner, '/profile')).occupation, null);
  assert.equal((await batch(steven, 'Private project at Acme')).recommended.length, 10);
  assert.equal(calls.length, initial + 5);
});

test('atomic completion rolls back on invalid selections and replays safely with immediate articles and one shared discovery job', async () => {
  const owner = await signup('AtomicFixture');
  const peer = await signup('PeerFixture');
  const draft = await validate(owner, 'Street Photography');
  const other = await validate(peer, 'Street Photography');
  const newTopic = { candidate: draft.selection.candidate };
  await finish(owner, { selections: [newTopic, { topicId: randomUUID() }] }, 404);
  assert.equal((await json(owner, '/profile')).onboardedAt, null);
  assert.equal((await json(owner, '/preferences')).notifications.briefing, false);
  assert.equal(await db('jarvis_topics').where({ normalized_name: 'street photography' }).first(), undefined);
  const values = { selections: [{ topicId: cyber.id }, newTopic, newTopic] };
  const [a, b] = await Promise.all([finish(owner, values), finish(owner, values),
    finish(peer, { selections: [{ candidate: other.selection.candidate }] })]);
  assert.equal(a.onboardedAt, b.onboardedAt);
  const rows = await json(owner, '/channels');
  assert.equal(rows.length, 2);
  const pending = rows.find(row => row.name === 'Street Photography');
  assert.equal(pending.readiness, 'preparing');
  assert.equal((await json(peer, '/channels'))[0].topicId, pending.topicId);
  assert.equal((await db('jarvis_feed').where({ user_id: owner.userId })).length, 0);
  assert.deepEqual((await json(owner, '/radar/feed')).items.map(row => row.id), [articleId]);
  assert.deepEqual((await json(peer, '/radar/feed')).items, []);
  assert.equal((await db('jarvis_briefings').where({ user_id: owner.userId })).length, 0);
  const key = coverageKey(pending.topicId);
  assert.equal((await db('jarvis_topic_jobs').where({ key })).length, 1);
  const jobs = new TopicJobs(db, config);
  const claimed = (await Promise.all([jobs.claim(key), jobs.claim(key)])).filter(Boolean);
  assert.equal(claimed.length, 1);
  const checkpoint = await jobs.reserve(claimed[0], 'search:completed');
  await jobs.checkpoint(claimed[0], 'search:completed', []);
  const uncertain = await jobs.reserve(claimed[0], 'search:uncertain');
  await jobs.pause(claimed[0]);
  const resumed = await jobs.claim(key);
  assert.equal((await jobs.reserve(resumed, 'search:completed')).id, checkpoint.id);
  await jobs.finish(resumed, 'unavailable', { coverage: 'missing' });
  assert.equal(await jobs.claim(key), null);
  await db('jarvis_topic_jobs').where({ key }).update({ updated_at: new Date(Date.now() - 121 * 60000) });
  const next = await jobs.claim(key);
  assert.ok(next);
  assert.equal((await jobs.reserve(next, 'search:completed')).replay, false);
  assert.equal((await jobs.reserve(next, 'search:uncertain')).id, uncertain.id);
  await jobs.finish(next, 'complete', { coverage: 'covered' });
  const { source_id } = await db('jarvis_articles').where({ id: articleId }).first();
  await db('jarvis_topic_sources').insert({ source_id, topic_id: pending.topicId, score: 90, facets: [], evidence: [],
    origin: 'operator', validated_at: new Date() });
  assert.equal((await json(peer, '/channels'))[0].readiness, 'preparing');
  await db('jarvis_articles').insert({ source_id, attribution_ids: [source_id], canonical_url: 'https://security.example/photo',
    title: 'Street photography techniques', excerpt: 'Photographers share their tips.', topics: ['street photography'],
    fetched_at: new Date(), identity_keys: [randomUUID().replaceAll('-', '').repeat(2)] });
  assert.equal((await json(peer, '/channels'))[0].readiness, 'ready');
  assert.equal((await json(peer, '/radar/feed')).items[0].title, 'Street photography techniques');
  assert.equal((await db('jarvis_topic_jobs').where({ key })).length, 1);
  assert.equal((await db('jarvis_polling_logs')).length, 0);
});

test('per-account wall time, quiet days, disabling, overlapping stories and concurrent same-day rescheduling', async t => {
  const { ProactiveEngine } = require('../dist/proactive/engine');
  const { localTime, localInstant, daysAfter } = require('../dist/proactive/time');
  const owner = await signup('ScheduleFixture');
  const actor = owner.userId;
  const engine = app.get(ProactiveEngine);
  const run = moment => engine.runOne('briefings', new AbortController().signal, moment, actor);
  await finish(owner, { selections: [{ topicId: cyber.id }] });
  const zone = 'America/New_York';
  const date = daysAfter(localTime(new Date(), zone).day, 1);
  const due = localInstant(date, '06:17', zone);
  const story = await db('jarvis_articles').where({ id: articleId }).first();
  await db('jarvis_articles').insert([1, 2].map(n => ({
    source_id: story.source_id, attribution_ids: [story.source_id], topics: ['cybersecurity'], fetched_at: new Date(),
    title: 'Cybersecurity research maps five emerging risks' + (n === 2 ? ' today!' : ''),
    canonical_url: 'https://security.example/overlap-' + n, excerpt: 'A public source excerpt.',
    identity_keys: [randomUUID().replaceAll('-', '').repeat(2)],
  })));
  assert.equal(await run(new Date(+due - 60000)), 'idle');
  assert.equal(+(await db('jarvis_proactive_state').where({ user_id: actor }).first()).next_briefing_at, +due);
  assert.deepEqual((await Promise.all([run(due), run(due)])).sort(), ['idle', 'ready']);
  await json(owner, '/preferences', 'PATCH', { notifications: { briefingTime: '09:45' } });
  assert.equal(await run(localInstant(date, '09:45', zone)), 'idle');
  const history = (await json(owner, '/briefings')).items;
  assert.equal(history.length, 1);
  const detail = await json(owner, '/briefings/' + history[0].id);
  assert.equal(detail.articles.length, 2);
  assert.ok(detail.articles.every(article => article.url.startsWith('https://security.example/')));
  assert.equal((await db('jarvis_notifications').where({ user_id: actor, kind: 'briefing' })).length, 1);
  assert.equal((await db('jarvis_notification_history').where({ user_id: actor })).length, 0);
  const maximum = config.proactive.automaticPerDay;
  t.after(() => { config.proactive.automaticPerDay = maximum; });
  config.proactive.automaticPerDay = 0;
  assert.equal(await run(localInstant(daysAfter(date, 1), '09:45', zone)), 'idle');
  config.proactive.automaticPerDay = maximum;
  await json(owner, '/preferences', 'PATCH', { notifications: { briefing: false } });
  assert.equal(await run(localInstant(daysAfter(date, 2), '09:45', zone)), 'idle');
  assert.equal((await json(owner, '/briefings')).items.length, 1);
});

test('public onboarding fences external search and enforces the shared follow cap across routes', async t => {
  const owner = await signup('LimitFixture');
  const limit = config.interests.followLimit;
  t.after(() => { config.interests.followLimit = limit; });
  config.interests.followLimit = 1;
  const entry = await db('jarvis_topics as t').where({ 't.master': true })
    .whereNotExists(db('jarvis_watchlists as w').whereRaw('w.topic_id=t.id').select(1)).first('t.id');
  const before = calls.length;
  const profile = await finish(owner, {
    occupation: 'SWE', occupationStatus: 'working', sourceDiscoveryConsent: undefined,
    selections: [{ topicId: entry.id }], otherInterests: ['Film photography'],
  });
  assert.equal(profile.backgroundName, 'Software Engineer');
  assert.equal(profile.preferences.privacy.sourceDiscoveryConsent, false);
  const jobs = new TopicJobs(db, config);
  const lease = await jobs.claim(coverageKey(entry.id));
  assert.ok(lease?.localOnly);
  assert.equal(await jobs.authorized(lease), false);
  await assert.rejects(jobs.reserve(lease, 'search:blocked', 'mock'), Fenced);
  assert.equal(await db('jarvis_web_search_usage').where({ user_id: owner.userId }).first(), undefined);
  assert.equal(calls.length, before);
  await jobs.finish(lease, 'unavailable');
  const prior = await follow(owner, { topicId: entry.id });
  assert.equal((await follow(owner, { topicId: entry.id })).id, prior.id);
  await json(owner, '/channels', 'POST', { topicId: cyber.id }, 409);
  await json(owner, '/radar/watchlists', 'POST', { topic: 'Cybersecurity' }, 409);
  assert.ok((await json(steven, '/channels')).length > 1);
});
