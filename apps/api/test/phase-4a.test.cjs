const assert = require('node:assert/strict');
const { randomBytes } = require('node:crypto');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { test, before, beforeEach, after } = require('node:test');
const knex = require('knex');
const { createApp } = require('../dist/app');
const { readConfig } = require('../dist/config');
const { DiscoveryPoller, nextDelay } = require('../dist/discovery/poller');
const { sourceSpec, registerSource } = require('../dist/discovery/registry');
const { DiscoveryError } = require('../dist/discovery/types');
const { MockProvider } = require('../dist/ai/providers');

const local = require('../knexfile.cjs');
const schema = 'jarvis_discovery_test_' + randomBytes(6).toString('hex');
const migration = '202611280004_phase_4a_discovery.cjs';
const config = readConfig({
  JARVIS_JWT_SECRET: randomBytes(32).toString('hex'),
  JARVIS_AI_MODE: 'mock',
  JARVIS_DISCOVERY_HOST_GAP_MS: '1000',
  JARVIS_DISCOVERY_TIMEOUT_MS: '500',
});
const rss = readFileSync(join(__dirname, 'fixtures/discovery/rss.xml'), 'utf8');
const atom = readFileSync(join(__dirname, 'fixtures/discovery/atom.xml'), 'utf8');
const rssUrl = 'https://fieldnotes.example.com/rss';
const atomUrl = 'https://courtside.example.com/atom';
const lastModified = 'Thu, 27 Nov 2025 09:00:00 GMT';
const active = () => new AbortController().signal;
let db, admin, app, base, created, aiRequests = 0;
let accessToken;

class Probe extends MockProvider {
  async complete() { aiRequests++; throw new Error('Unexpected AI completion'); }
  async *stream() { aiRequests++; yield { type: 'delta', text: 'Unexpected AI stream' }; }
}
const response = (endpoint, body, status = 200, etag = '"fixture"') => ({
  url: new URL(endpoint), body, status, etag, lastModified,
});
const fixtureTransport = { fetch: async endpoint => response(endpoint, endpoint === atomUrl ? atom : rss) };

before(async () => {
  assert.equal(local.connection.host, '127.0.0.1');
  assert.equal(local.connection.database, 'jarvis_dev');
  admin = knex(local);
  await admin.raw('create schema ??', [schema]);
  created = true;
  db = knex({ ...local, searchPath: [schema], migrations: { ...local.migrations, schemaName: schema } });
  for (const name of ['202611280001_phase_1b_accounts.cjs', '202611280002_phase_2_ai_engine.cjs',
    '202611280003_phase_3_assistant.cjs', migration]) assert.ok((await db.migrate.up({ name }))[1].includes(name));
  app = await createApp(db, config, true, new Probe());
  await app.listen(0, '127.0.0.1');
  base = await app.getUrl();
  const account = await fetch(base + '/auth/register', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'discovery-account@example.test', displayName: 'Reader', password: 'fixture-password-only' }),
  });
  assert.equal(account.status, 201);
  ({ accessToken } = await account.json());
});

beforeEach(async () => {
  await db.raw('truncate jarvis_polling_logs, jarvis_articles, jarvis_sources');
});

after(async () => {
  try {
    if (app) await app.close();
    if (db) {
      assert.equal(aiRequests, 0);
      assert.equal(Number((await db('jarvis_token_usage').count('* as count').first()).count), 0);
      assert.deepEqual((await db.migrate.down({ name: migration }))[1], [migration]);
      for (const table of ['jarvis_sources', 'jarvis_articles', 'jarvis_polling_logs']) assert.equal(await db.schema.hasTable(table), false);
      assert.equal(await db.schema.hasTable('jarvis_memories'), true);
    }
  } finally {
    if (db) await db.destroy();
    if (admin) {
      try { if (created) await admin.raw('drop schema if exists ?? cascade', [schema]); }
      finally { await admin.destroy(); }
    }
  }
});

const register = (endpoint = rssUrl, payload = {}, transport = fixtureTransport) =>
  registerSource(db, config.discovery, transport, sourceSpec.parse({ endpoint, intervalSeconds: 60, ...payload }));
const readyAgain = id => db('jarvis_sources').where({ id }).update({ last_poll_at: new Date(0), next_poll_at: new Date(0), host_retry_until: null });
const rows = id => db('jarvis_polling_logs').where({ source_id: id }).orderBy('started_at');
const client = (transport = fixtureTransport, settings = config.discovery) => new DiscoveryPoller(db, settings, transport);
const sourceRow = id => db('jarvis_sources').where({ id }).first();
async function request(path, authenticated = true, method = 'GET') {
  return fetch(base + path, { method, headers: authenticated ? { Authorization: 'Bearer ' + accessToken } : undefined });
}
async function waitUntil(check) {
  for (let turn = 0; turn < 100; turn++) {
    if (await check()) return;
    await delay(10);
  }
  assert.fail('Polling condition did not occur');
}

test('source registration validates the connector before storing and shares results across accounts', async () => {
  await assert.rejects(register(rssUrl, { connector: 'atom' }), { code: 'CONNECTOR_MISMATCH' });
  assert.equal((await db('jarvis_sources')).length, 0);
  const source = await register(rssUrl + '#ignored', { topics: ['Education'] });
  assert.equal(source.endpoint_url, rssUrl);
  assert.deepEqual(source.topics, ['education', 'photography']);
  assert.equal(source.last_successful_poll_at, null);
  await assert.rejects(register(rssUrl), /already registered/);

  assert.equal((await request('/discovery/sources', false)).status, 401);
  assert.equal((await request('/discovery/articles', false)).status, 401);
  assert.equal((await request('/discovery/sources', true, 'POST')).status, 404);
  const pending = await (await request('/discovery/sources')).json();
  assert.equal(pending.items[0].state, 'pending');
  await client().runCycle(active(), source.id);
  const sources = await (await request('/discovery/sources?limit=1')).json();
  assert.equal(sources.items[0].state, 'available');
  assert.ok(sources.items[0].updatedAt);
  assert.ok(!Object.hasOwn(sources.items[0], 'endpoint_url'));
  assert.ok(!Object.hasOwn(sources.items[0], 'lease_token'));
  const page = await (await request('/discovery/articles?limit=1&sourceId=' + source.id)).json();
  assert.equal(page.items.length, 1);
  assert.equal(page.hasMore, true);
  assert.equal(page.items[0].source.name, source.name);
  const detailPath = '/discovery/articles/' + page.items[0].id;
  assert.equal((await request(detailPath, false)).status, 401);
  const detail = await (await request(detailPath)).json();
  assert.equal(detail.source.name, source.name);
  assert.equal(detail.content, null);
  assert.ok(!Object.hasOwn(detail, 'fingerprint'));

  const other = await fetch(base + '/auth/register', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'second-discovery-account@example.test', displayName: 'Another Reader', password: 'fixture-password-only' }),
  });
  const { accessToken: second } = await other.json();
  assert.equal((await (await fetch(base + detailPath, { headers: { Authorization: 'Bearer ' + second } })).json()).id, detail.id);
  assert.equal((await request('/discovery/articles/not-a-uuid')).status, 400);
});

test('duplicate IDs, normalized global URLs, conservative fingerprints, and repeated polling preserve attribution', async () => {
  const first = await register();
  const second = await register(atomUrl);
  const poller = client();
  const results = await poller.runCycle(active());
  assert.deepEqual(results.map(item => item.metrics.fetched).sort(), [2, 3]);
  const articles = await db('jarvis_articles');
  assert.equal(articles.length, 3);
  const shared = articles.find(row => row.canonical_url.includes('morning-light'));
  assert.deepEqual(new Set(shared.attribution_ids), new Set([first.id, second.id]));
  assert.equal((await (await request('/discovery/articles?sourceId=' + second.id)).json()).items.length, 2);
  assert.deepEqual(await poller.runCycle(active(), first.id), []); // enforced host gap
  await readyAgain(first.id);
  const [repeat] = await poller.runCycle(active(), first.id);
  assert.deepEqual(repeat.metrics, { fetched: 3, inserted: 0, duplicates: 2, skipped: 1 });
  const changed = rss.replaceAll('/stories/morning-light?', '/stories/alternate-light?');
  await readyAgain(first.id);
  const [byExternal] = await client({ fetch: async endpoint => response(endpoint, changed) }).runCycle(active(), first.id);
  assert.equal(byExternal.metrics.inserted, 0);
  const reissued = changed.replace('field:morning-light', 'field:new-id').replaceAll('/stories/alternate-light?', '/stories/another-light?');
  await readyAgain(first.id);
  const [byFingerprint] = await client({ fetch: async endpoint => response(endpoint, reissued) }).runCycle(active(), first.id);
  assert.equal(byFingerprint.metrics.inserted, 0);
  assert.equal((await db('jarvis_articles')).length, 3);
  const logs = await rows(first.id);
  assert.deepEqual(logs.map(log => [log.fetched_items, log.skipped_items]), [[3, 1], [3, 1], [3, 1], [3, 1]]);
  assert.ok(logs.every(log => log.duration_ms >= 0 && log.http_status === 200 && log.completed_at));
});

test('HTTP 304 preserves validators and parsed failures leave last successful data untouched', async () => {
  const source = await register();
  await client().runCycle(active(), source.id);
  await readyAgain(source.id);
  const [polled] = await client({ fetch: async (endpoint, options) => {
    assert.deepEqual(options, { etag: '"fixture"', lastModified });
    return response(endpoint, null, 304, '"changed-on-304"');
  } }).runCycle(active(), source.id);
  assert.equal(polled.outcome, 'not_modified');
  assert.equal(polled.metrics.inserted, 0);
  assert.equal((await sourceRow(source.id)).http_etag, '"fixture"');
  const previous = (await sourceRow(source.id)).last_successful_poll_at;
  const logs = await rows(source.id);
  assert.equal(logs.at(-1).http_status, 304);
  await readyAgain(source.id);
  await client({ fetch: async endpoint => response(endpoint, '<rss broken', 200, '"bad-xml"') }).runCycle(active(), source.id);
  const current = await sourceRow(source.id);
  assert.equal(current.http_etag, '"fixture"');
  assert.deepEqual(current.last_successful_poll_at, previous);
  assert.equal(current.consecutive_failures, 1);
  assert.equal((await (await request('/discovery/sources')).json()).items[0].state, 'delayed');
  assert.equal((await rows(source.id)).at(-1).error_code, 'XML_INVALID');
});

test('workers claim a source once and enforce shared per-host limits', async () => {
  const a = await register();
  const b = await register('https://fieldnotes.example.com/other');
  let calls = 0;
  let release;
  const once = new Promise(resolve => { release = resolve; });
  const transport = { fetch: async endpoint => { calls++; await once; return response(endpoint, rss); } };
  const first = client(transport).runCycle(active(), a.id);
  await waitUntil(() => calls === 1);
  assert.deepEqual(await client(transport).runCycle(active(), a.id), []);
  assert.deepEqual(await client(transport).runCycle(active(), b.id), []);
  release();
  assert.equal((await first)[0].outcome, 'success');
  assert.equal(calls, 1);
  assert.equal((await rows(a.id)).length, 1);
  assert.equal((await rows(b.id)).length, 0);
});

test('expired leases recover and a stale response cannot write articles or headers', async () => {
  const source = await register();
  let complete;
  const holding = new Promise(resolve => { complete = resolve; });
  const stale = client({ fetch: () => holding }, { ...config.discovery, timeoutMs: 3000 }).runCycle(active(), source.id);
  await waitUntil(async () => (await sourceRow(source.id)).lease_token !== null);
  await db('jarvis_sources').where({ id: source.id }).update({ lease_expires_at: new Date(0), last_poll_at: new Date(0) });
  const [fresh] = await client().runCycle(active(), source.id);
  assert.equal(fresh.outcome, 'success');
  complete(response(rssUrl, rss.replace('Five frames from a city walk', 'Stale result'), 200, '"stale"'));
  assert.equal((await stale)[0].outcome, 'stale');
  assert.equal((await sourceRow(source.id)).http_etag, '"fixture"');
  assert.equal((await db('jarvis_articles').where({ title: 'Stale result' })).length, 0);
  assert.deepEqual((await rows(source.id)).map(log => log.outcome), ['lease_expired', 'success']);
});

test('timeout, 429, retry, cancellation, disabled sources, and log retention are bounded', async () => {
  const source = await register();
  const sibling = await register('https://fieldnotes.example.com/another');
  const rate = client({ fetch: async () => { throw new DiscoveryError('HTTP_STATUS', 429, 180000); } });
  const [failed] = await rate.runCycle(active(), source.id);
  assert.equal(failed.outcome, 'failed');
  const held = await sourceRow(source.id);
  assert.ok(+held.next_poll_at - +held.last_poll_at >= 180000);
  assert.equal((await rows(source.id))[0].http_status, 429);
  assert.deepEqual(await rate.runCycle(active()), []);
  await db('jarvis_sources').where({ id: source.id }).update({ last_poll_at: new Date(0) });
  assert.deepEqual(await rate.runCycle(active(), source.id), []);
  assert.deepEqual(await rate.runCycle(active(), sibling.id), []);
  await rate.changeStatus(sibling.id, false);
  assert.ok(nextDelay({ ...held, consecutive_failures: 2 }, new DiscoveryError('TIMEOUT'), () => 0) >= 240000);

  await readyAgain(source.id);
  const never = client({ fetch: () => new Promise(() => {}) }, { ...config.discovery, timeoutMs: 100 });
  // Keep a handle active while testing the unref'ed deadline deterministic fixture.
  const keepAlive = setInterval(() => {}, 50);
  try {
    const [timed] = await never.runCycle(active(), source.id);
    assert.equal(timed.error, 'TIMEOUT');
  } finally { clearInterval(keepAlive); }
  assert.equal((await rows(source.id)).at(-1).error_code, 'TIMEOUT');

  await readyAgain(source.id);
  const abort = new AbortController();
  const inFlight = never.runCycle(abort.signal, source.id);
  await waitUntil(async () => (await sourceRow(source.id)).lease_token !== null);
  abort.abort();
  assert.equal((await inFlight)[0].outcome, 'cancelled');
  await readyAgain(source.id);
  await never.changeStatus(source.id, false);
  assert.deepEqual(await never.runCycle(active(), source.id), []);
  assert.equal((await (await request('/discovery/sources')).json()).items.find(item => item.id === source.id).state, 'disabled');
  await db('jarvis_polling_logs').update({ started_at: new Date(0), completed_at: new Date(0) });
  await client().runCycle(active());
  assert.equal((await rows(source.id)).length, 0);
  await never.changeStatus(source.id, true);
  await readyAgain(source.id);
  assert.equal((await client().runCycle(active(), source.id))[0].outcome, 'success');
  assert.equal((await sourceRow(source.id)).consecutive_failures, 0);
});
