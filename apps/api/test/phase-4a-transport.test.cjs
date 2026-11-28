const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { Readable } = require('node:stream');
const { test } = require('node:test');
const { parseFeed } = require('../dist/discovery/connectors');
const { SecureFeedHttp, readBody, retryAfter } = require('../dist/discovery/http');
const { endpointUrl, isPublicAddress } = require('../dist/discovery/urls');

const fixture = name => readFileSync(join(__dirname, 'fixtures/discovery', name + '.xml'), 'utf8');
const url = new URL('https://feeds.example.com/latest');
const publicIp = { address: '93.184.216.34', family: 4 };
const active = () => new AbortController().signal;

test('RSS normalizes links, optional attributes, plain text, feed metadata, and licensed content', () => {
  const rss = parseFeed(fixture('rss'), url, false);
  assert.equal(rss.kind, 'rss');
  assert.equal(rss.name, 'Field Notes Weekly');
  assert.equal(rss.language, 'en-us');
  assert.deepEqual(rss.topics, ['photography']);
  assert.equal(rss.fetchedItems, 3);
  assert.equal(rss.items.length, 2);
  const [first, second] = rss.items;
  assert.equal(first.canonicalUrl, 'https://fieldnotes.example.com/stories/morning-light?issue=2');
  assert.equal(first.externalId, 'field:morning-light');
  assert.equal(first.author, 'River Wells');
  assert.match(first.excerpt, /A field guide/);
  assert.ok(!first.excerpt.includes('DO_NOT_STORE'));
  assert.equal(first.content, null);
  assert.equal(first.image.width, 800);
  assert.equal(first.publishedAt.toISOString(), '2025-11-27T09:00:00.000Z');
  assert.equal(second.publishedAt, null);
  assert.equal(second.author, null);
  assert.equal(parseFeed(fixture('rss'), url, true, 'rss').items[0].content, 'Long-form feed text reserved for licensed sources.');
});

test('Atom resolves base links, namespaced fields, subjects, and skips remote inline content', () => {
  const atom = parseFeed(fixture('atom'), url, true, 'atom');
  assert.equal(atom.externalId, 'urn:example:courtside');
  assert.equal(atom.language, 'en');
  assert.equal(atom.websiteUrl, 'https://courtside.example.com/');
  assert.equal(atom.items[0].canonicalUrl, 'https://courtside.example.com/stories/community-tennis');
  assert.equal(atom.items[0].image.url, 'https://courtside.example.com/images/court.jpg');
  assert.equal(atom.items[0].author, 'Sam Ledger');
  assert.match(atom.items[0].excerpt, /^Volunteer groups/);
  assert.equal(atom.items[0].content, null);
  assert.deepEqual(atom.items[0].topics, ['community sport']);
  assert.equal(atom.items[1].author, null);
  assert.throws(() => parseFeed(fixture('atom'), url, false, 'rss'), { code: 'CONNECTOR_MISMATCH' });
});

test('XML rejects malformed structure, DTDs, entity expansion, and excessive depth', () => {
  assert.throws(() => parseFeed('<rss version="2.0"><channel></rss>', url, false), { code: 'XML_INVALID' });
  assert.throws(() => parseFeed('<!DOCTYPE rss SYSTEM "file:///not-read"><rss version="2.0"/>', url, false), { code: 'XML_POLICY' });
  assert.throws(() => parseFeed('<!DOCTYPE rss [<!ENTITY sample "x">]><rss version="2.0">&sample;</rss>', url, false), { code: 'XML_POLICY' });
  assert.throws(() => parseFeed('<rss version="2.0">' + '<nested>'.repeat(60) + '</nested>'.repeat(60) + '</rss>', url, false), { code: 'XML_POLICY' });
  assert.throws(() => parseFeed('<rss version="2.0"><channel>&unknown;</channel></rss>', url, false), { code: 'XML_INVALID' });
});

test('outbound policy rejects credentials, unsupported ports and schemes, and nonpublic addresses', () => {
  for (const invalid of ['http://feeds.example.com/a', 'file:///not-read', 'https://name:pass@feeds.example.com/feed',
    'https://feeds.example.com:8010/feed', 'https://localhost/foo', 'https://publisher.internal/rss', 'https://feeds.example.com/rss?token=fixture',
    'https://127.1/feed', 'https://[::1]/feed']) {
    assert.throws(() => endpointUrl(invalid), { code: 'URL_POLICY' });
  }
  for (const address of ['0.0.0.0', '127.0.0.1', '10.1.1.1', '169.254.169.254', '100.64.0.1', '192.0.0.1',
    '192.0.2.24', '198.18.0.1', '224.0.0.1', '::', '::1', '::ffff:127.0.0.1', 'fe80::1', 'fc00::1', '2001:db8::1',
    '2002:7f00:1::', '3fff::1', '64:ff9b::7f00:1']) assert.equal(isPublicAddress(address), false, address);
  assert.equal(isPublicAddress(publicIp.address), true);
  assert.equal(isPublicAddress('2606:4700::1111'), true);
});

test('HTTP pins the validated address, independently verifies redirects, and keeps conditional requests bounded', async () => {
  const calls = [];
  const client = new SecureFeedHttp(1024, async () => [publicIp], async (hop, pin, headers, max) => {
    calls.push({ hop: hop.href, pin, headers, max });
    return calls.length === 1 ? { status: 302, headers: { location: '/new-feed' }, body: null }
      : { status: 304, headers: { etag: '"new-tag"' }, body: null };
  });
  const data = await client.fetch(url.href, { etag: '"initial"', lastModified: 'Thu, 27 Nov 2025 09:00:00 GMT' }, active());
  assert.equal(data.status, 304);
  assert.equal(data.url.pathname, '/new-feed');
  assert.deepEqual(calls.map(call => call.pin), [publicIp, publicIp]);
  assert.equal(calls[1].headers['If-None-Match'], '"initial"');
  assert.equal(calls[1].headers['If-Modified-Since'], 'Thu, 27 Nov 2025 09:00:00 GMT');
  assert.equal(calls[1].max, 1024);

  let resolutions = 0;
  let connections = 0;
  const rebind = new SecureFeedHttp(1024, async () => ++resolutions === 1 ? [publicIp] : [{ address: '127.0.0.1', family: 4 }],
    async () => { connections++; return { status: 302, headers: { location: '/new-feed' }, body: null }; });
  await assert.rejects(rebind.fetch(url.href, {}, active()), { code: 'DNS_POLICY' });
  assert.equal(connections, 1);
  const mixed = new SecureFeedHttp(1024, async () => [publicIp, { address: '::1', family: 6 }],
    async () => { assert.fail('mixed DNS answer must not be used'); });
  await assert.rejects(mixed.fetch(url.href, {}, active()), { code: 'DNS_POLICY' });

  for (const location of ['https://other.example.com/feed', 'https://127.0.0.1/notes', 'http://feeds.example.com/new', 'https://user:secret@feeds.example.com/']) {
    const redirects = new SecureFeedHttp(1024, async () => [publicIp], async () => ({ status: 302, headers: { location }, body: null }));
    await assert.rejects(redirects.fetch(url.href, {}, active()), { code: 'REDIRECT_POLICY' });
  }
});

test('HTTP rejects oversized and compressed input, malformed encoding, and parses bounded Retry-After', async () => {
  await assert.rejects(readBody(Readable.from([Buffer.from('x')]), { 'content-length': '3000' }, 1024), { code: 'RESPONSE_SIZE' });
  await assert.rejects(readBody(Readable.from([Buffer.alloc(700), Buffer.alloc(500)]), {}, 1024), { code: 'RESPONSE_SIZE' });
  await assert.rejects(readBody(Readable.from([Buffer.from('x')]), { 'content-encoding': 'gzip' }, 1024), { code: 'RESPONSE_ENCODING' });
  const malformed = new SecureFeedHttp(1000, async () => [publicIp], async () => ({ status: 200, headers: {}, body: Buffer.from([0xc3, 0x28]) }));
  await assert.rejects(malformed.fetch(url.href, {}, active()), { code: 'RESPONSE_ENCODING' });
  const rate = new SecureFeedHttp(1000, async () => [publicIp], async () => ({ status: 429, headers: { 'retry-after': '300' }, body: null }));
  await assert.rejects(rate.fetch(url.href, {}, active()), { code: 'HTTP_STATUS', httpStatus: 429, retryAfterMs: 300000 });
  assert.equal(retryAfter('Thu, 27 Nov 2025 09:00:00 GMT', Date.parse('2025-11-27T08:58:00Z')), 120000);
  assert.equal(retryAfter('9999999999'), 86400000);
});

test('HTTP deadline prevents a delayed DNS answer from initiating a connection', async () => {
  const controller = new AbortController();
  let finish;
  const client = new SecureFeedHttp(1000, () => new Promise(resolve => { finish = resolve; }), async () => {
    assert.fail('cancelled lookup must not connect');
  });
  const fetch = client.fetch(url.href, {}, controller.signal);
  controller.abort(new DOMException('timeout', 'TimeoutError'));
  await assert.rejects(fetch, { code: 'TIMEOUT' });
  finish([publicIp]);
});
