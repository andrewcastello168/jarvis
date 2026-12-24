const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID, randomBytes } = require('node:crypto');
const knex = require('knex');
const local = require('../knexfile.cjs');
const { createApp } = require('../dist/app');
const { readConfig } = require('../dist/config');
const { Automations, nextMonitor } = require('../dist/proactive/automations');
const { ContextService } = require('../dist/assistant/context');
const { PluginService } = require('../dist/plugins/service');
const { LapseOAuth } = require('../dist/plugins/oauth');
const { action } = require('../dist/plugins/contracts');
const { localPluginTurn, parseTool } = require('../dist/plugins/routing');
const secret = () => randomBytes(32).toString('hex');
const config = readConfig({
  JARVIS_JWT_SECRET: secret(),
  JARVIS_PLUGIN_KEY: secret(),
  JARVIS_LAPSE_MODE: 'live',
  JARVIS_LAPSE_ORIGIN: 'https://lapse.example',
  JARVIS_LAPSE_REDIRECT_URI: 'https://jarvis.example/plugins/lapse/callback',
  JARVIS_LAPSE_CLIENT_ID: 'fixture',
  JARVIS_LAPSE_CLIENT_SECRET: secret(),
  JARVIS_PLUGIN_REQUESTS_PER_MINUTE: '30',
});
const schema = 'jarvis_v3_' + randomBytes(8).toString('hex');
const password = secret();
let root, db, app, base, member, other;
const signal = () => AbortSignal.timeout(6000);
async function api(user, path, method = 'GET', body, status = 200) {
  const res = await fetch(base + path, {
    method,
    headers: { 'Content-Type': 'application/json', ...(user && { Authorization: 'Bearer ' + user.accessToken }) },
    body: JSON.stringify(body),
  });
  assert.equal(res.status, status, method + ' ' + path);
  if (status !== 204) return res.json();
}
async function register(displayName) {
  const user = await api(
    null,
    '/auth/register',
    'POST',
    { displayName, email: displayName + '@example.test', password },
    201,
  );
  await api(user, '/profile/onboarding', 'POST', {
    displayName,
    language: 'English',
    timezone: 'UTC',
    interests: [],
    goals: [],
  });
  return user;
}
before(async () => {
  assert.equal(local.connection.host, '127.0.0.1');
  assert.equal(local.connection.database, 'jarvis_dev');
  root = knex(local);
  await root.raw('create schema ??', [schema]);
  db = knex({ ...local, searchPath: [schema], migrations: { ...local.migrations, schemaName: schema } });
  await db.migrate.latest();
  app = await createApp(db, config, true);
  await app.listen(0, '127.0.0.1');
  base = await app.getUrl();
  member = await register('Meridian');
  other = await register('Horizon');
});
after(async () => {
  await app?.close();
  await db?.destroy();
  await root?.raw('drop schema if exists ?? cascade', [schema]);
  await root?.destroy();
});

test('personal context, session boundaries, selective revocation and privacy', async () => {
  const context = app.get(ContextService);
  assert.ok((await context.retrieve(member.userId, 'nama gw siapa')).some((r) => r.text === 'Meridian'));
  assert.equal(localPluginTurn('What is my briefing schedule?'), false);
  assert.ok(
    (await context.retrieve(member.userId, 'What is my briefing schedule?')).some(
      (r) => r.text === 'Daily briefing is turned off',
    ),
  );
  assert.ok(
    !(await context.retrieve(member.userId, 'How should I study?')).some((r) => r.text.includes('briefing')),
  );
  assert.ok(!(await context.retrieve(other.userId, 'what is my name')).some((r) => r.text === 'Meridian'));
  await api(other, '/preferences', 'PATCH', { privacy: { personalization: false } });
  assert.deepEqual(await context.retrieve(other.userId, 'who am I'), []);
  const peer = await api(null, '/auth/login', 'POST', { email: 'Meridian@example.test', password });
  const sessions = await api(member, '/auth/sessions');
  assert.equal(sessions.length, 2);
  assert.ok(!JSON.stringify(sessions).includes('token'));
  const remote = sessions.find((s) => !s.current);
  await api(other, '/auth/sessions/' + remote.id, 'DELETE', undefined, 204);
  await api(peer, '/auth/me');
  await api(member, '/auth/sessions/' + sessions.find((s) => s.current).id, 'DELETE', undefined, 409);
  await api(member, '/auth/sessions/' + remote.id, 'DELETE', undefined, 204);
  await api(peer, '/auth/me', 'GET', undefined, 401);
  assert.equal((await api(member, '/auth/sessions')).length, 1);
});

test('monitor recurrence respects DST gaps and repeated local times', () => {
  assert.equal(
    nextMonitor('02:17', null, 'America/New_York', new Date('2026-03-08T06:00Z')).toISOString(),
    '2026-03-08T07:00:00.000Z',
  );
  assert.equal(
    nextMonitor('01:17', 0, 'America/New_York', new Date('2026-11-01T05:18Z')).toISOString(),
    '2026-11-08T06:17:00.000Z',
  );
});

test('watch ownership, article search, concurrent checks, history, pause and delete', async () => {
  const runner = app.get(Automations);
  await api(null, '/automations', 'GET', undefined, 401);
  await api(member, '/preferences', 'PATCH', { notifications: { radarAlerts: true, maxDailyAlerts: 2 } });
  await api(member, '/radar/watchlists', 'POST', { topic: 'Software Engineering', priority: 5 }, 201);
  const watch = await db('jarvis_watchlists').where({ user_id: member.userId }).first();
  const input = { kind: 'topic', watchId: watch.id, time: '00:00' };
  await api(other, '/automations', 'POST', input, 409);
  const task = await api(member, '/automations', 'POST', input, 201);
  await api(member, '/automations', 'POST', input, 409);
  await api(other, '/automations/' + task.id, 'DELETE', undefined, 404);
  const now = new Date();
  await db('jarvis_automations')
    .where({ id: task.id })
    .update({ created_at: new Date(+now - 7200000), next_at: now });
  const [source] = await db('jarvis_sources')
    .insert({
      name: 'Engineering Journal',
      endpoint_url: 'https://journal.example.com/feed',
      endpoint_host: 'journal.example.com',
      connector: 'rss',
      poll_interval_seconds: 1800,
    })
    .returning('id');
  await db('jarvis_articles').insert({
    source_id: source.id,
    canonical_url: 'https://journal.example.com/story',
    title: 'Software Engineering and builds',
    excerpt: 'New compiler updates',
    topics: ['software engineering'],
    language: 'en',
    identity_keys: ['v3:builds'],
    attribution_ids: [source.id],
    published_at: new Date(+now - 3600000),
    fetched_at: now,
  });
  assert.equal((await api(member, '/discovery/articles?q=COMPILER')).items.length, 1);
  assert.equal((await api(member, '/discovery/articles?q=%25')).items.length, 0);
  await Promise.all([runner.runDue(signal(), now), runner.runDue(signal(), now)]);
  const result = await api(member, '/automations');
  assert.equal(result.runs.length, 1);
  assert.equal(result.runs[0].status, 'notified');
  assert.equal((await api(other, '/automations')).runs.length, 0);
  const inbox = await api(member, '/notifications');
  assert.equal(inbox.items[0].target.kind, 'article');
  await db('jarvis_automations').where({ id: task.id }).update({ next_at: now });
  await runner.runDue(signal(), now);
  assert.equal((await api(member, '/notifications')).items.length, 1);
  await api(member, '/automations/' + task.id, 'PATCH', { enabled: false }, 204);
  assert.equal(await runner.runDue(signal(), new Date(+now + 86400000)), 0);
  await api(member, '/automations/' + task.id, 'PATCH', { enabled: true }, 204);
  await api(member, '/automations/' + task.id, 'DELETE', undefined, 204);
  assert.deepEqual((await api(member, '/automations')).items, []);
});

test('live adapter contract with isolated transport, explicit consent, receipt verification and no replay', async () => {
  const user = member.userId;
  let record,
    writes = 0,
    scope = 'items:read',
    tamper = false;
  const transport = async (origin, path, _signal, token, form, basic, write) => {
    if (path === '/oauth/token')
      return { status: 200, data: { access_token: secret(), token_type: 'Bearer', scope, expires_in: 600 } };
    if (path === '/oauth/revoke') return { status: 200 };
    if (path === '/integrations/v1/identity')
      return { status: 200, data: { issuer: origin, subject: 'fixture-member' } };
    if (path.startsWith('/integrations/v1/categories?'))
      return { status: 200, data: { items: [{ id: 8, name: 'Errands' }], nextCursor: null } };
    assert.ok(token);
    if (!write) {
      if (path.includes('from=')) return { status: 200, data: { items: [record], nextCursor: null } };
      return record
        ? {
            status: 200,
            data: { ...record, notes: 'private text' },
            etag: tamper ? '"broken"' : '"' + record.version + '"',
          }
        : { status: 404 };
    }
    writes++;
    assert.match(write.key, /^[a-f0-9-]{36}$/);
    if (record) assert.equal(write.version, record.version);
    if (write.method === 'DELETE') {
      record = null;
      return { status: 204 };
    }
    const body = write.body;
    const event = {
      durationSeconds: null,
      durationDays: null,
      foldPolicy: 'EARLIER',
      location: null,
      meetingUrl: null,
      reminderTime: null,
      ...JSON.parse(JSON.stringify(body.event)),
    };
    record = {
      id: record?.id || randomUUID(),
      version: secret(),
      name: body.itemName || record?.name,
      category: 'Errands',
      categoryId: 8,
      itemKind: 'EVENT',
      repeatMode: 'ONCE',
      event,
      currentOccurrences: [],
      nextOccurrence: { startDate: event.startDate, endDate: event.startDate },
    };
    return {
      status: write.method === 'POST' ? 201 : 200,
      data: { id: record.id, version: record.version },
      etag: '"' + record.version + '"',
    };
  };
  const adapter = new LapseOAuth(config.plugins.oauth, config.plugins.key, transport);
  const service = new PluginService(db, config, adapter);
  const grant = async (scopes = []) => {
    const url = new URL((await service.connect(user, 'lapse', new Date(), scopes)).authorizationUrl);
    assert.equal(url.searchParams.get('scope'), ['items:read', ...scopes].join(' '));
    return service.callback(url.searchParams.get('state'), 'code', config.plugins.oauth.origin);
  };
  scope = 'items:read items:delete';
  assert.equal(await grant(), false);
  scope = 'items:read';
  assert.equal(await grant(), true);
  await assert.rejects(service.changeScope(user, 'lapse', 'items:create', true));
  await service.disconnect(user, 'lapse');
  scope = 'items:read items:create items:update items:delete';
  assert.equal(await grant(scope.split(' ').slice(1)), true);
  const command = 'Remind me to renew my driving license next month.';
  assert.ok(localPluginTurn(command));
  const run = (call) => service.run(user, randomUUID(), call, { origin: 'manual' }, signal());
  const categories = await run(parseTool(command, '2030-01-03', true));
  assert.equal(categories.result.categories[0].id, 8);
  const event = { startDate: '2030-02-04', allDay: false, startTime: '13:07', timezone: 'Europe/Paris' };
  const create = action('lapse.events.create', { itemName: 'Renew license', mcId: 8, event, reminderTimes: [0] });
  const decide = (id) => service.decide(user, id, 'confirm', signal());
  const pending = await run(create);
  assert.equal(pending.state, 'pending');
  assert.equal(pending.categoryName, 'Errands');
  assert.equal(writes, 0);
  await assert.rejects(service.decide(other.userId, pending.id, 'confirm', signal()));
  await Promise.all([decide(pending.id), decide(pending.id)]);
  assert.equal(writes, 1);
  const saved = await service.status(user, pending.id);
  assert.equal(saved.state, 'succeeded');
  assert.ok(!JSON.stringify(saved).includes('private text'));
  assert.equal(saved.result.items[0].event.startTime, '13:07');
  const today = new Date().toISOString().slice(0, 10);
  await api(member, '/preferences', 'PATCH', { notifications: { reminders: true, briefing: true } });
  await service.changeScope(user, 'lapse', 'briefing:read', true);
  const monitor = new Automations(db, config, service);
  const time = new Date();
  const monitored = await monitor.add(user, { kind: 'lapse', weekday: null, time: '00:00' }, time);
  await db('jarvis_automations').where({ id: monitored.id }).update({ next_at: time });
  const future = record.nextOccurrence;
  record.nextOccurrence = { startDate: today, endDate: today };
  const briefing = await service.briefing(user, randomUUID(), today, today, signal(), time);
  assert.equal((await service.briefingView(user, briefing.execution)).result.items[0].event.startTime, '13:07');
  await monitor.runDue(signal(), time);
  const checked = await monitor.list(user);
  assert.equal(checked.upcoming.items[0].name, 'Renew license');
  assert.equal(checked.runs[0].status, 'notified');
  await service.changeScope(user, 'lapse', 'items:read', false);
  assert.ok(!(await monitor.list(user)).upcoming);
  assert.equal(await service.briefingView(user, briefing.execution), null);
  await service.changeScope(user, 'lapse', 'items:read', true);
  await monitor.change(user, monitored.id);
  record.nextOccurrence = future;
  const target = () => ({ itemId: record.id, version: record.version, expectedName: record.name });
  const stale = target();
  const reschedule = await run(
    action('lapse.items.update', { ...target(), event: { ...event, startTime: '16:43' } }),
  );
  const updated = await decide(reschedule.id);
  assert.equal(updated.state, 'succeeded', updated.code);
  assert.equal(updated.result.items[0].event.startTime, '16:43');
  const old = await run(action('lapse.items.delete', stale));
  assert.equal((await decide(old.id)).state, 'failed');
  assert.equal(writes, 2);
  const cancelled = await run(action('lapse.items.delete', target()));
  await service.changeScope(user, 'lapse', 'items:delete', false);
  assert.equal((await decide(cancelled.id)).state, 'cancelled');
  await service.changeScope(user, 'lapse', 'items:delete', true);
  const remove = await run(action('lapse.items.delete', target()));
  assert.ok((await decide(remove.id)).result.deleted);
  assert.equal(writes, 3);
  tamper = true;
  const uncertain = await run(create);
  assert.equal((await decide(uncertain.id)).state, 'ambiguous');
  await decide(uncertain.id);
  assert.equal(writes, 4);
  assert.ok(!JSON.stringify(await db('jarvis_plugin_audit')).includes('license'));
});
