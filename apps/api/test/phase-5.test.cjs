const assert = require('node:assert/strict');
const { randomBytes, randomUUID } = require('node:crypto');
const { setTimeout: delay } = require('node:timers/promises');
const { before, after, test } = require('node:test');
const knex = require('knex');
const { createApp } = require('../dist/app');
const { readConfig } = require('../dist/config');
const { BrainService } = require('../dist/ai/service');
const { MockProvider } = require('../dist/ai/providers');
const { ContextService } = require('../dist/assistant/context');
const { RadarRanking } = require('../dist/radar/ranking');
const { ProactiveEngine } = require('../dist/proactive/engine');
const { PushDelivery } = require('../dist/proactive/delivery');
const { ExpoDelivery, MockDelivery } = require('../dist/proactive/providers');
const { addEvent } = require('../dist/proactive/events');
const { daysAfter, localInstant, localTime, quietUntil } = require('../dist/proactive/time');

const local = require('../knexfile.cjs');
const schema = 'jarvis_proactive_test_' + randomBytes(6).toString('hex');
const migration = '202611290007_phase_5_proactive.cjs';
const dayMs = 86_400_000;
const model = { id: 'mock/briefing-fixtures', name: 'Local briefing fixtures', enabled: true, streaming: true,
  structuredOutput: true, maxInputTokens: 8192, maxOutputTokens: 512, timeoutMs: 3500,
  inputMicrosPerMillion: 1000000, outputMicrosPerMillion: 1000000 };
const env = {
  JARVIS_JWT_SECRET: randomBytes(32).toString('hex'), JARVIS_AI_MODE: 'mock',
  JARVIS_AI_MODELS_JSON: JSON.stringify([model]), JARVIS_AI_ROUTES_JSON: JSON.stringify({ assistant_chat: model.id, daily_briefing: model.id }),
  JARVIS_BRIEFING_AI_ENABLED: 'true', JARVIS_PUSH_MODE: 'mock', JARVIS_PUSH_KEY: randomBytes(32).toString('hex'),
};
const config = readConfig(env);
const tick = () => new Date(Date.now() + 1000);
const active = () => new AbortController().signal;

class AiProbe extends MockProvider {
  seen = [];
  invalid = false;
  gate;
  async complete(request, signal) {
    if (request.structured?.name !== 'jarvis_daily_briefing') return super.complete(request, signal);
    this.seen.push(JSON.parse(request.messages.at(-1).content));
    if (this.gate) await this.gate(signal);
    const result = await super.complete(request, signal);
    return this.invalid ? { ...result, text: JSON.stringify({ items: [{ item: 8, excerpt: 'This claim was never in a source.' }] }) } : result;
  }
}
class DeliveryProbe extends MockDelivery {
  sends = [];
  receiptCalls = [];
  outcome = 'ok';
  async send(message, id, signal) {
    this.sends.push(message);
    if (this.outcome === 'ambiguous') return { state: 'ambiguous' };
    if (this.outcome === 'rate') return { state: 'failed', error: 'RATE_LIMIT' };
    return super.send(message, id, signal);
  }
  async receipts(ids, signal) {
    this.receiptCalls.push(ids);
    return this.outcome === 'expired' ? new Map(ids.map(id => [id, { state: 'failed', error: 'DEVICE_NOT_REGISTERED' }])) : super.receipts(ids, signal);
  }
}

let admin, db, app, base, engine, ranking, delivery, stories, ada, guest, adaBriefing;
const ai = new AiProbe(0);
const push = new DeliveryProbe();
const view = (table, user) => db(table).where({ user_id: user.userId });
const select = (table, user) => view(table, user).select('*');

async function json(path, account, method = 'GET', body, expected = 200) {
  const response = await fetch(base + path, {
    method, headers: { ...(account ? { Authorization: 'Bearer ' + account.accessToken } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = response.status === 204 ? undefined : await response.json();
  assert.equal(response.status, expected, JSON.stringify(data));
  return data;
}
async function user(name, timeZone = 'UTC') {
  const account = await json('/auth/register', null, 'POST', {
    email: name + '@example.test', displayName: name, password: 'fixture-password-only',
  }, 201);
  await json('/profile/onboarding', account, 'POST', { displayName: name, language: 'English', timezone: timeZone,
    interests: [], goals: [] });
  return account;
}
const prefs = (account, notifications, privacy) => json('/preferences', account, 'PATCH', { notifications, privacy });
const install = (account, installationId, token, expected = 200) => json('/devices', account, 'POST', {
  installationId, token, permission: 'granted', platform: 'android',
}, expected);
const regular = { briefing: true, briefingTime: '00:00', quietStart: '00:00', quietEnd: '00:00' };
const watch = (account, priority = 5) => json('/radar/watchlists', account, 'POST', { topic: 'Backend systems', priority }, 201);
const token = number => 'ExponentPushToken[local-fixture-' + number + ']';
async function run(account, scope = 'briefings', now = tick(), runner = engine) {
  return runner.runOne(scope, active(), now, account.userId);
}
async function openNotification(account, id) {
  const event = await json('/notifications/' + id, account);
  await json('/notifications/' + id + '/read', account, 'PATCH', undefined, 204);
  return json('/briefings/' + event.target.id, account);
}

before(async () => {
  assert.equal(local.connection.host, '127.0.0.1');
  assert.equal(local.connection.database, 'jarvis_dev');
  admin = knex(local);
  await admin.raw('create schema ??', [schema]);
  db = knex({ ...local, searchPath: [schema], migrations: { ...local.migrations, schemaName: schema } });
  const [, files] = await db.migrate.latest();
  assert.ok(files.includes(migration));
  await db('jarvis_proactive_policy').update({ briefing_local_time: '00:00' });
  app = await createApp(db, config, true, ai);
  await app.listen(0, '127.0.0.1');
  base = await app.getUrl();
  ranking = app.get(RadarRanking);
  engine = app.get(ProactiveEngine);
  delivery = new PushDelivery(db, config, push);
  const [source] = await db('jarvis_sources').insert({ name: 'Local Engineering Journal', endpoint_url: 'https://journal.example.com/feed',
    endpoint_host: 'journal.example.com', connector: 'rss', poll_interval_seconds: 1800 }).returning('id');
  const entries = [
    ['cooldowns', 'Backend systems and smoother retries', 'Better retry controls reduce queue pressure. The authors compare two documented approaches.'],
    ['shadowing', 'Backend systems in shadow mode', 'Shadow traffic lets a platform validate requests before switching.'],
    ['sampling', 'Backend systems and request sampling', 'Teams sample traffic to inspect real workloads.'],
    ['lighting', 'Lighting for portrait photography', 'Diffused window light softens the edges of a portrait.'],
  ];
  stories = await db('jarvis_articles').insert(entries.map(([slug, title, excerpt], index) => ({
    source_id: source.id, canonical_url: 'https://journal.example.com/' + slug, title, excerpt,
    topics: [index < 3 ? 'backend systems' : 'photography'], language: 'en', identity_keys: ['phase5:' + slug], attribution_ids: [source.id],
    published_at: new Date(Date.now() - (index + 1) * 3600000), fetched_at: new Date(),
  }))).returning('*');
});

after(async () => {
  try {
    if (app) await app.close();
    if (db && await db.schema.hasTable('jarvis_briefings')) {
      await db.migrate.down({ name: '202612250019_intelligence.cjs' });
      await db.migrate.down({ name: '202612230017_consumer.cjs' });
      await db.migrate.down({ name: '202612220016_v2.cjs' });
      await db.migrate.down({ name: '202611290008_phase_6a_plugins.cjs' });
      assert.deepEqual((await db.migrate.down({ name: migration }))[1], [migration]);
      for (const table of ['jarvis_briefings', 'jarvis_notifications', 'jarvis_devices', 'jarvis_proactive_state', 'jarvis_notification_history']) {
        assert.equal(await db.schema.hasTable(table), false);
      }
      assert.equal(await db.schema.hasTable('jarvis_watchlists'), true);
      assert.equal(await db.schema.hasTable('jarvis_topics'), true);
      assert.ok((await db('jarvis_token_usage').where({ purpose: 'daily_briefing' })).length);
    }
  } finally {
    if (db) await db.destroy();
    if (admin) {
      await admin.raw('drop schema if exists ?? cascade', [schema]);
      await admin.destroy();
    }
  }
});

test('local schedules cross midnight, skip spring gaps and choose the first repeated minute', () => {
  assert.equal(localInstant('2026-12-01', '07:00', 'Asia/Jakarta').toISOString(), '2026-12-01T00:00:00.000Z');
  assert.equal(localInstant('2026-03-08', '02:30', 'America/New_York').toISOString(), '2026-03-08T07:00:00.000Z');
  assert.equal(localInstant('2026-11-01', '01:30', 'America/New_York').toISOString(), '2026-11-01T05:30:00.000Z');
  assert.equal(localTime(new Date('2026-11-01T00:10Z'), 'America/New_York').day, '2026-10-31');
  assert.equal(quietUntil(new Date('2026-11-01T02:30Z'), 'America/New_York', '22:00', '07:00').toISOString(), '2026-11-01T12:00:00.000Z');
  assert.equal(quietUntil(new Date('2026-11-01T02:30Z'), 'America/New_York', '00:00', '00:00'), null);
});

test('ranked Radar to distinct daily briefing, private notification, ticket, receipt and authenticated content', async () => {
  await json('/notifications', null, 'GET', undefined, 401);
  ada = await user('Ada-fixture');
  guest = await user('Guest-fixture');
  const before = await json('/briefings/latest', ada);
  assert.equal(before.state, 'disabled');
  await prefs(ada, { ...regular, briefingAiConsent: true, personalInsights: true, push: true });
  await watch(ada);
  await json('/goals', ada, 'POST', { title: 'Confidential goal title', targetDate: daysAfter(localTime(tick(), 'UTC').day, 1) }, 201);
  await install(ada, randomUUID(), token(1));
  await ranking.runOne(active(), ada.userId);
  const ranked = await json('/radar/feed', ada);
  assert.ok(ranked.items.some(row => row.relevance.score >= 90));
  assert.ok(!ranked.items.some(row => row.id === stories[3].id));
  const now = tick();
  assert.deepEqual((await Promise.all([run(ada, 'briefings', now), run(ada, 'briefings', now)])).sort(), ['idle', 'ready']);
  assert.equal(await run(ada, 'briefings', now), 'idle');

  const latest = await json('/briefings/latest', ada);
  assert.equal(latest.state, 'ready');
  adaBriefing = latest.briefing;
  assert.equal(adaBriefing.method, 'mock');
  assert.ok(adaBriefing.insight.body.includes('Confidential goal title'));
  assert.ok(adaBriefing.articles.every(article => stories.some(story => story.id === article.id && story.excerpt.startsWith(article.excerpt))));
  assert.equal(ai.seen.length, 1);
  assert.doesNotMatch(JSON.stringify(ai.seen), /Confidential goal title|Ada-fixture|jarvis_push_token/);
  assert.equal((await select('jarvis_briefings', ada)).length, 1);
  const [usage] = await view('jarvis_token_usage', ada).where({ purpose: 'daily_briefing' });
  assert.equal(usage.simulated, true);
  assert.ok(Number(usage.charged_micros) > 0);

  const events = (await json('/notifications', ada)).items;
  assert.equal(events.length, 1);
  assert.equal((await json('/notifications/unread', ada)).count, 1);
  assert.equal((await json('/notifications/unread', guest)).count, 0);
  assert.equal((await json('/briefings', guest)).items.length, 0);
  await json('/notifications/' + events[0].id, guest, 'GET', undefined, 404);
  await json('/notifications/' + events[0].id + '/read', guest, 'PATCH', undefined, 404);
  await json('/briefings/' + adaBriefing.id, guest, 'GET', undefined, 404);

  const counts = await Promise.all([delivery.process(active(), now), delivery.process(active(), now)]);
  assert.deepEqual(counts.sort(), [0, 1]);
  assert.equal(push.sends[0].body, 'You have a new update.');
  assert.equal(push.sends[0].notificationId, events[0].id);
  assert.equal((await select('jarvis_notification_history', ada))[0].state, 'submitted');
  assert.equal(await delivery.receipts(active(), now), 1);
  assert.equal((await select('jarvis_notification_history', ada))[0].state, 'accepted');
  assert.equal(await delivery.process(active(), now), 0);
  assert.equal(push.sends.length, 1);
  const status = await json('/notifications/delivery', ada);
  assert.equal(status.latestAttempt.state, 'accepted');
  assert.doesNotMatch(JSON.stringify(status), /mock-|fixture-1|ciphertext|nonce/);

  const opened = await openNotification(ada, events[0].id);
  assert.equal(opened.id, adaBriefing.id);
  assert.equal((await json('/discovery/articles/' + opened.articles[0].id, ada)).id, opened.articles[0].id);
  assert.equal((await json('/notifications/unread', ada)).count, 0);
});

test('manual refresh is deduplicated, limited and accounted separately', async () => {
  const first = await json('/briefings/refresh', ada, 'POST', undefined, 202);
  const duplicate = await json('/briefings/refresh', ada, 'POST', undefined, 202);
  assert.equal(duplicate.id, first.id);
  assert.notEqual(first.id, adaBriefing.id);
  assert.equal(await run(ada), 'ready');
  await json('/briefings/refresh', ada, 'POST', undefined, 429);
  const rows = await select('jarvis_briefings', ada);
  assert.equal(rows.length, 2);
  assert.ok(rows.some(row => row.kind === 'manual'));
  assert.notEqual(rows[0].request_id, rows[1].request_id);
  assert.equal((await view('jarvis_token_usage', ada).where({ purpose: 'daily_briefing' })).length, 2);
  assert.equal((await select('jarvis_notifications', ada)).length, 1);
});

test('Radar alerts respect quiet hours, cap, dismissal, threshold and event idempotency', async () => {
  const account = await user('Reader-fixture');
  await prefs(account, { radarAlerts: true, maxDailyAlerts: 1, quietStart: '00:00', quietEnd: '23:59', push: true });
  await install(account, randomUUID(), token(2));
  await watch(account);
  await ranking.runOne(active(), account.userId);
  const now = tick();
  const quietNow = localTime(now, 'UTC').time === '23:59' ? new Date(+now + 60_000) : now;
  assert.equal(await run(account, 'alerts', quietNow), 'quiet');
  assert.equal((await select('jarvis_notifications', account)).length, 0);

  await prefs(account, { quietStart: '00:00', quietEnd: '00:00' });
  await view('jarvis_feed', account).where({ article_id: stories[2].id }).update({ score: 75 });
  await json('/radar/feedback/' + stories[1].id, account, 'PATCH', { dismissed: true });
  assert.equal(await run(account, 'alerts', now), 'created');
  const [alert] = await select('jarvis_notifications', account);
  assert.equal(alert.article_id, stories[0].id);
  assert.equal(await run(account, 'alerts', now), 'idle');
  const sameDay = new Date(+now + 16 * 60_000);
  if (localTime(sameDay, 'UTC').day === localTime(now, 'UTC').day) assert.equal(await run(account, 'alerts', sameDay), 'capped');
  assert.equal((await select('jarvis_notifications', account)).length, 1);

  await json('/radar/feedback/' + stories[0].id, account, 'PATCH', { dismissed: true });
  const sent = push.sends.length;
  assert.equal(await delivery.process(active(), now), 1);
  assert.equal(push.sends.length, sent);
  assert.equal((await select('jarvis_notification_history', account))[0].state, 'cancelled');
  await json('/notifications/read-all', account, 'PATCH', undefined, 204);
  assert.equal((await json('/notifications/unread', account)).count, 0);
});

test('disabled AI, over-budget and invalid outputs fall back, and empty briefings skip delivery', async () => {
  const empty = await user('Empty-fixture');
  await prefs(empty, regular);
  assert.equal(await run(empty), 'ready');
  assert.deepEqual((await json('/briefings/latest', empty)).briefing.articles, []);
  assert.equal((await select('jarvis_notifications', empty)).length, 0);
  const budget = await user('Budget-fixture');
  const disabled = await user('Offline-fixture');
  const invalid = await user('Invalid-fixture');
  for (const account of [budget, disabled, invalid]) {
    await prefs(account, { ...regular, briefingAiConsent: true });
    await watch(account);
    await ranking.runOne(active(), account.userId);
  }
  await db('jarvis_budgets').insert({ scope_key: budget.userId, user_id: budget.userId, period: 'daily', limit_micros: 0 });
  const n = ai.seen.length;
  assert.equal(await run(budget), 'ready');
  assert.equal((await json('/briefings/latest', budget)).briefing.method, 'local');
  assert.equal(ai.seen.length, n);
  assert.equal((await view('jarvis_token_usage', budget).where({ purpose: 'daily_briefing' })).length, 0);

  const localConfig = readConfig({ JARVIS_JWT_SECRET: env.JARVIS_JWT_SECRET });
  const localEngine = new ProactiveEngine(db, localConfig, new BrainService(db, localConfig, null), new ContextService(db, localConfig));
  assert.equal(await run(disabled, 'briefings', tick(), localEngine), 'ready');
  assert.equal((await json('/briefings/latest', disabled)).briefing.method, 'local');
  ai.invalid = true;
  try {
    assert.equal(await run(invalid), 'ready');
    const briefing = (await json('/briefings/latest', invalid)).briefing;
    assert.equal(briefing.method, 'local');
    assert.doesNotMatch(JSON.stringify(briefing), /never in a source/);
    assert.equal((await view('jarvis_token_usage', invalid).where({ purpose: 'daily_briefing' })).length, 1);
  } finally { ai.invalid = false; }
});

test('mid-generation consent revocation fences output and recovers without repeating the AI request', async () => {
  const member = await user('Consent-fixture');
  await prefs(member, { ...regular, briefingAiConsent: true });
  await watch(member);
  await ranking.runOne(active(), member.userId);
  let release;
  let start;
  const entered = new Promise(resolve => { start = resolve; });
  const hold = new Promise(resolve => { release = resolve; });
  ai.gate = async () => { start(); await hold; };
  const pending = run(member);
  try {
    await Promise.race([entered, delay(2500).then(() => assert.fail('Briefing provider did not start'))]);
    await prefs(member, { briefingAiConsent: false });
  } finally { ai.gate = undefined; release(); }
  assert.equal(await pending, 'stale');
  assert.equal(await run(member), 'ready');
  assert.equal((await json('/briefings/latest', member)).briefing.method, 'local');
  assert.equal((await view('jarvis_token_usage', member).where({ purpose: 'daily_briefing' })).length, 1);
});

async function queueFor(account, key, at = tick()) {
  let [briefing] = await select('jarvis_briefings', account);
  if (!briefing) {
    [briefing] = await db('jarvis_briefings').insert({ user_id: account.userId, kind: 'daily', local_date: localTime(at, 'UTC').day,
      timezone: 'UTC', policy: 'fixture', status: 'ready', expires_at: new Date(+at + dayMs) }).returning('*');
  }
  await db.transaction(tx => addEvent(tx, config, { user: account.userId, kind: 'briefing', eventKey: key,
    title: 'Private fixture title', body: 'Sensitive briefing fixture', localDay: localTime(at, 'UTC').day,
    briefing, expiresAt: new Date(+at + dayMs) }, true, at));
}

test('rotation, logout, same-token reassociation, and preference revocation cancel queued deliveries', async () => {
  const one = await user('Installation-one');
  const two = await user('Installation-two');
  for (const account of [one, two]) await prefs(account, { ...regular, push: true });
  const installation = randomUUID();
  await install(one, installation, token(3));
  const [prior] = await select('jarvis_devices', one);
  assert.ok(prior.token_ciphertext && !prior.token_ciphertext.includes('fixture'));
  await queueFor(one, 'before-rotation');
  await install(one, installation, token(4));
  const [rotated] = await select('jarvis_devices', one);
  assert.equal(rotated.id, prior.id);
  assert.notEqual(rotated.token_digest, prior.token_digest);
  assert.notEqual(rotated.revision, prior.revision);
  assert.equal((await select('jarvis_notification_history', one))[0].state, 'cancelled');

  await queueFor(one, 'before-switch');
  await install(two, installation, token(4));
  assert.equal((await select('jarvis_devices', one))[0].token_ciphertext, null);
  assert.ok((await select('jarvis_notification_history', one)).every(row => row.state === 'cancelled'));
  await json('/devices/' + installation, one, 'DELETE', undefined, 204);
  assert.equal((await select('jarvis_devices', two))[0].revoked_at, null);
  await queueFor(two, 'before-opt-out');
  await prefs(two, { push: false });
  await prefs(two, { push: true });
  assert.equal((await select('jarvis_notification_history', two))[0].state, 'cancelled');
  await queueFor(two, 'before-logout');
  await json('/auth/logout', null, 'POST', { refreshToken: two.refreshToken }, 204);
  assert.ok((await select('jarvis_devices', two)).every(row => row.revoked_at && !row.token_digest));
  assert.ok((await select('jarvis_notification_history', two)).every(row => row.state === 'cancelled'));
  assert.equal(await delivery.process(active(), tick()), 0);
});

test('permanent receipt failure revokes only the matched token, and ambiguous requests never replay', async () => {
  await prefs(guest, { ...regular, push: true });
  const id = randomUUID();
  await install(guest, id, token(8));
  await queueFor(guest, 'receipt-unregistered');
  push.outcome = 'expired';
  let now = tick();
  assert.equal(await delivery.process(active(), now), 1);
  await install(guest, id, token(9));
  assert.equal(await delivery.receipts(active(), now), 1);
  assert.equal((await select('jarvis_devices', guest))[0].revoked_at, null);
  assert.equal((await select('jarvis_notification_history', guest))[0].error_code, 'DEVICE_NOT_REGISTERED');

  await queueFor(guest, 'current-token-unregistered');
  now = tick();
  assert.equal(await delivery.process(active(), now), 1);
  assert.equal(await delivery.receipts(active(), now), 1);
  assert.ok((await select('jarvis_devices', guest))[0].revoked_at);

  await install(guest, id, token(10));
  await queueFor(guest, 'submission-unknown');
  push.outcome = 'ambiguous';
  now = tick();
  const before = push.sends.length;
  assert.equal(await delivery.process(active(), now), 1);
  assert.equal(await delivery.process(active(), now), 0);
  assert.equal(await delivery.receipts(active(), now), 0);
  assert.equal(push.sends.length, before + 1);
  assert.ok((await select('jarvis_notification_history', guest)).some(row => row.state === 'ambiguous' && row.attempt === 1));
  push.outcome = 'ok';
});

test('Expo transport uses official fixed endpoints and keeps ticket errors sanitized', async () => {
  const seen = [];
  const expo = new ExpoDelivery('test-only', async (url, init) => {
    seen.push({ url, init });
    if (url.endsWith('/send')) return Response.json({ data: [{ status: 'ok', id: 'ticket-a' }] });
    return Response.json({ data: { 'ticket-a': { status: 'error', message: 'hidden token value', details: { error: 'DeviceNotRegistered' } } } });
  });
  const message = { to: token(10), title: 'JARVIS', body: 'Update', notificationId: randomUUID(), ttl: 900 };
  assert.deepEqual(await expo.send(message, randomUUID(), active()), { state: 'submitted', id: 'ticket-a' });
  assert.deepEqual((await expo.receipts(['ticket-a'], active())).get('ticket-a'), { state: 'failed', error: 'DEVICE_NOT_REGISTERED' });
  assert.equal(seen[0].url, 'https://exp.host/--/api/v2/push/send');
  assert.equal(seen[0].init.redirect, 'error');
  assert.deepEqual(JSON.parse(seen[0].init.body)[0].data, { notificationId: message.notificationId });
  assert.equal(seen[1].url, 'https://exp.host/--/api/v2/push/getReceipts');
});

test('grouped alerts show qualified related articles without sending them as new alerts', async () => {
  const member = await user('Grouped-fixture');
  await prefs(member, { radarAlerts: true, maxDailyAlerts: 2, quietStart: '00:00', quietEnd: '00:00' });
  await watch(member);
  await ranking.runOne(active(), member.userId);
  const now = tick();
  assert.equal(await run(member, 'alerts', now), 'created');
  const [notice] = await select('jarvis_notifications', member);
  assert.equal(notice.article_id, stories[0].id);
  assert.deepEqual(new Set(notice.related_articles), new Set([stories[1].id, stories[2].id]));
  assert.equal((await json('/notifications/' + notice.id, member)).related.length, 2);
  await json('/radar/feedback/' + stories[1].id, member, 'PATCH', { dismissed: true });
  assert.deepEqual((await json('/notifications/' + notice.id, member)).related.map(row => row.id), [stories[2].id]);
  assert.equal(await run(member, 'alerts', new Date(+now + 3 * 3_600_000)), 'idle');
  assert.equal((await select('jarvis_notifications', member)).length, 1);
});

test('quiet hours postpone delivery and a definite rate rejection can retry once due', async () => {
  await prefs(guest, { quietStart: '22:00', quietEnd: '07:00' });
  const date = daysAfter(localTime(tick(), 'UTC').day, 1);
  const early = localInstant(date, '06:30', 'UTC');
  const release = localInstant(date, '07:00', 'UTC');
  await queueFor(guest, 'quiet-delivery-fixture', early);
  const [notification] = await view('jarvis_notifications', guest).where({ event_key: 'quiet-delivery-fixture' });
  const attempts = () => view('jarvis_notification_history', guest).where({ notification_id: notification.id }).orderBy('attempt');
  const sent = push.sends.length;
  assert.equal(await delivery.process(active(), early), 1);
  assert.equal(push.sends.length, sent);
  assert.equal(+(await attempts().first()).next_at, +release);
  assert.equal(await delivery.process(active(), new Date(+release - 1000)), 0);
  push.outcome = 'rate';
  try {
    assert.equal(await delivery.process(active(), release), 1);
    const rows = await attempts();
    assert.equal(rows[0].state, 'failed');
    assert.equal(rows[0].retryable, true);
    assert.equal(rows[1].attempt, 2);
    assert.equal(rows[1].state, 'queued');
    push.outcome = 'ok';
    const retry = new Date(+release + 2 * 60_000);
    assert.equal(await delivery.process(active(), retry), 1);
    assert.equal(await delivery.receipts(active(), retry), 1);
    assert.equal((await attempts())[1].state, 'accepted');
  } finally { push.outcome = 'ok'; }
});
