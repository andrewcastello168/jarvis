// Optional Chromium acceptance test. Use only the dedicated local database and local exports.
const { chromium } = require('playwright-core');
const { createRequire } = require('node:module');
const { createServer } = require('node:http');
const { once } = require('node:events');
const { randomBytes } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const api = createRequire(path.resolve(__dirname, '../../apps/api/package.json'));
const knex = api('knex');
const { createApp } = api('./dist/app');
const { readConfig } = api('./dist/config');
const { JobRunner } = api('./dist/internal/jobs');
const local = api('./knexfile.cjs');
const schema = 'jarvis_ui_test_' + randomBytes(6).toString('hex');
const secret = () => randomBytes(32).toString('hex');
const password = secret();
const output = process.env.JARVIS_UI_SCREENSHOTS;
const servers = [];
const apiUrl = 'http://127.0.0.1:3102';
const webOrigins = ['http://127.0.0.1:8091', 'http://127.0.0.1:8092'];
const allowed = [apiUrl, ...webOrigins];
const bareId = 'gemini-3.8-flash';
const geminiId = 'ag/gemini-3.8-flash-high';
const lapse = require('./lapse-contract.cjs');
const readerOnly = process.argv.includes('--reader');
const personalContext = process.argv.includes('--personal-context');
const contract = process.argv.includes('--lapse-contract') ? lapse.fixture() : null;
const proxy = process.argv.includes('--admin-proxy');
const adminOnly = process.argv.includes('--admin-only');
const unconfigured = process.argv.includes('--unconfigured');
const config = readConfig({
  JARVIS_AI_REQUESTS_PER_MINUTE: '20',
  JARVIS_AI_MODE: adminOnly || unconfigured || contract ? 'disabled' : 'mock',
  JARVIS_LAPSE_MODE: adminOnly || unconfigured ? 'disabled' : 'mock',
  ...(contract && lapse.settings),
  JARVIS_PLUGIN_KEY: secret(),
  JARVIS_JWT_SECRET: secret(),
  JARVIS_CREDENTIAL_KEY: secret(),
  JARVIS_WEB_ORIGINS: webOrigins.join(','),
});

async function serve(dir, port) {
  const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.ttf': 'font/ttf' };
  const server = createServer((req, res) => {
    const file = new URL(req.url, 'http://localhost').pathname;
    const asset = path.resolve(dir, '.' + (file === '/' ? '/index.html' : file));
    const type = types[path.extname(asset)];
    if (!type || !asset.startsWith(path.resolve(dir) + path.sep) || !fs.existsSync(asset)) {
      res.writeHead(404).end();
      return;
    }
    res.writeHead(200, { 'Content-Type': type });
    fs.createReadStream(asset).pipe(res);
  });
  server.listen(port, '127.0.0.1');
  await once(server, 'listening');
  servers.push(server);
}

async function snapshot(page, name) {
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), name);
  if (output) await page.screenshot({ path: path.join(output, name + '.png') });
}

async function isolatedPage(browser, opts) {
  const page = await browser.newPage(opts);
  await page.route('**/*', (route) =>
    allowed.includes(new URL(route.request().url()).origin) ? route.continue() : route.abort(),
  );
  return page;
}

async function run() {
  assert.equal(local.connection.host, '127.0.0.1');
  assert.equal(local.connection.database, 'jarvis_dev');
  const http = api('./dist/discovery/http');
  const savedRequest = http.outbound.providerRequest;
  const savedFeed = http.SecureFeedHttp.prototype.fetch;
  let retry = true;
  http.SecureFeedHttp.prototype.fetch = async (endpoint) => {
    const url = new URL(endpoint);
    if (url.hostname === 'github.blog' && retry) {
      retry = false;
      throw new (api('./dist/discovery/types').DiscoveryError)('CONNECT_FAILED');
    }
    return {
      url, status: 200,
      body: `<rss version="2.0"><channel><title>Publication</title><item><title>Release</title>
        <link>https://journal.example/${url.hostname}</link></item></channel></rss>`,
    };
  };
  const savedIssuer = http.outbound.issuerRequest;
  if(contract) http.outbound.issuerRequest = contract.issuer;
  const savedFetch = global.fetch;
  global.fetch = async (url, init) => {
    if (String(url).startsWith('https://api.inferhub.dev/')) {
      if (url.endsWith('/models'))
        return Response.json({
          data: [
            { id: bareId, owned_by: 'alias' },
            { id: geminiId, output_modality: 'text' },
          ],
        });
      assert.equal(url, 'https://api.inferhub.dev/v1/chat/completions');
      const body = JSON.parse(init.body);
      if (body.model === geminiId) {
        assert.equal(body.stream, true);
        const headers = new Headers(init.headers);
        if (headers.has('x-max-input-price')) {
          assert.equal(headers.get('x-max-input-price'), '0.010000');
          assert.equal(headers.get('x-max-output-price'), '0.040000');
          return Response.json(
            { error: { type: 'no_capacity', source: 'inferhub', error_class: 'rate_limit' } },
            { status: 503 },
          );
        }
        assert.deepEqual([...headers.keys()], ['authorization', 'content-type']);
        if (body.messages[0].content === 'Limit check') {
          return new Response(
            'data: {"choices":[{"delta":{},"finish_reason":"length"}]}\n\n' +
              'data: {"choices":[],"usage":{"prompt_tokens":150,"completion_tokens":64,"cost":0.000010}}\n\n' +
              'data: [DONE]',
            { headers: { 'content-type': 'text/event-stream' } },
          );
        }
        return new Response(
          ':heartbeat\n\ndata: {"choices":[{"delta":{"content":"Hasil dari 1 + 1 adalah **2**."}}]}\n\n' +
            'data: {"choices":[],"usage":{"prompt_tokens":9,"completion_tokens":122,"cost":0.00001857}}\n\n' +
            'data: [DONE]\n\n',
          { headers: { 'content-type': 'text/event-stream' } },
        );
      }
      assert.equal(body.model, bareId);
      return Response.json(
        {
          detail: [{ loc: ['body', 'model'], input: body.messages, msg: 'Private validation message' }],
        },
        { status: 422 },
      );
    }
    return savedFetch(url, init);
  };
  // Test the complete browser → Nest → ledger path without sending a key outside the test.
  http.outbound.providerRequest = async (url, init) => {
    assert.ok(url.startsWith('https://integration.example/v1/'));
    if (url.endsWith('/models'))
      return Response.json({
        data: [
          { id: 'isolated-model', pricing: { input_usd_per_million: 0.02, output_usd_per_million: 0.03 } },
          { id: 'isolated-fast', pricing: { input_usd_per_million: 0.01, output_usd_per_million: 0.05 } },
          { id: 'isolated-extended' },
          ...Array.from({ length: 622 }, (_, i) => ({ id: 'catalog-entry-' + i })),
        ],
      });
    const payload = JSON.parse(init.body);
    assert.ok(['isolated-model', 'isolated-fast'].includes(payload.model));
    if (payload.messages[0]?.content === 'Capacity test')
      return Response.json(
        { error: { error_class: 'capacity_saturated' } },
        { status: 429, headers: { 'retry-after': '60' } },
      );
    return Response.json({
      choices: [{ message: { content: 'Isolated transport reply' } }],
      usage: { prompt_tokens: 9, completion_tokens: 3 },
    });
  };
  const admin = knex(local);
  const db = knex({ ...local, searchPath: [schema], migrations: { ...local.migrations, schemaName: schema } });
  let app, browser;
  try {
    if (output) fs.mkdirSync(output, { recursive: true });
    await admin.raw('create schema ??', [schema]);
    if (adminOnly) {
      for (let i = 0; i < 17; i++) await db.migrate.up();
    } else await db.migrate.latest();
    app = await createApp(db, config, true);
    await app.listen(3102, '127.0.0.1');
    await serve(process.env.JARVIS_TEST_WEB_DIST || 'apps/mobile/dist', 8091);
    const staticAdmin = require('../../apps/admin/dev.cjs');
    const adminServer = proxy ? require('./admin-proxy.cjs')(staticAdmin, webOrigins[1], apiUrl) : staticAdmin;
    adminServer.listen(8092, '127.0.0.1');
    await once(adminServer, 'listening');
    servers.push(adminServer);
    const auth = app.get(api('./dist/auth').AuthService);
    const email = 'owner@example.test';
    const owner = await auth.register({ email, displayName: 'Alex', password });
    await api('./dist/admin/security').provisionOwner(db, owner.userId, email, password);
    for (const name of ['Member', 'Staff'])
      await auth.register({ email: name.toLowerCase() + '@example.test', displayName: name, password });
    const [source] = await db('jarvis_sources')
      .insert({
        name: 'Research journal',
        connector: 'rss',
        endpoint_url: 'https://journal.example/feed',
        endpoint_host: 'journal.example',
        topics: ['artificial intelligence'],
        last_successful_poll_at: new Date(),
        poll_interval_seconds: 3600,
      })
      .returning('id');
    await db('jarvis_articles').insert({
      source_id: source.id,
      canonical_url: 'https://journal.example/story',
      title: 'Small language models on mobile devices',
      excerpt: 'A study of local inference and memory use.',
      topics: ['artificial intelligence'],
      published_at: new Date(),
      fetched_at: new Date(),
      attribution_ids: [source.id],
      identity_keys: [secret()],
    });
    browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH, headless: true });
    if (!process.argv.includes('--admin-only')) {
      await mobile(browser, () =>
        app.get(JobRunner).dispatch('proactive', AbortSignal.timeout(10000), owner.userId),
      );
    }
    if (adminOnly) {
      const topics = await db('jarvis_topics').whereIn('name', [
        'Artificial Intelligence', 'Cloud Computing', 'Software Engineering', 'Technology',
      ]);
      await db('jarvis_watchlists').insert(topics.map((topic) => ({
        user_id: owner.userId, topic_id: topic.id, topic: topic.name, normalized_topic: topic.normalized_name,
      })));
    }
    if (!readerOnly && !unconfigured && !contract && !personalContext)
      await consoleUi(
        browser,
        () => app.get(JobRunner).dispatch('proactive', AbortSignal.timeout(10000)),
        adminOnly ? () => db.migrate.latest() : null,
      );
  } finally {
    global.fetch = savedFetch;
    http.outbound.issuerRequest = savedIssuer;
    http.outbound.providerRequest = savedRequest;
    http.SecureFeedHttp.prototype.fetch = savedFeed;
    await browser?.close();
    for (const server of servers) server.close();
    await app?.close();
    await db.destroy();
    await admin.raw('drop schema if exists ?? cascade', [schema]);
    await admin.destroy();
  }
}

async function consoleUi(browser, tick, upgrade) {
  const errors = [];
  const p = await isolatedPage(browser, { viewport: { width: 1360, height: 960 } });
  p.setDefaultTimeout(6000);
  p.on('dialog', (d) => d.accept());
  p.on('pageerror', (e) => errors.push(e.message));
  p.on('response', (r) => {
    if (r.status() >= 400 && !r.url().endsWith('/auth/refresh')) console.log(r.status(), r.url());
  });
  await p.goto('http://127.0.0.1:8092/');
  const click = async (name) => p.getByRole('button', { name, exact: true }).first().click();
  const label = (name) => p.getByLabel(name, { exact: true });
  const navigate = async (name) => {
    const item = name === 'AI Engine' ? 'Overview' : name === 'Overview' ? 'Service overview' : name;
    if (p.viewportSize().width <= 780) await click('Navigation');
    await p.locator('#navigation').getByRole('link', { name: item, exact: true }).click();
  };
  const account = p.locator('#accountButton');
  const logout = async (width) => {
    assert.equal(await p.getByRole('button', { name: 'Sign out' }).count(), 0);
    await account.click();
    await snapshot(p, 'Menu-' + width);
    await click('Sign out');
    await label('Email address').waitFor();
  };
  const view = async (name, width = 1360) => {
    await p.getByRole('heading', { name, exact: true, level: 1 }).waitFor();
    await p.waitForTimeout(170);
    const max = await p.evaluate(() => document.documentElement.scrollWidth);
    if (max > width + 1) errors.push(name + ' overflow ' + max);
    await snapshot(p, 'admin-' + name.split(' ')[0] + width);
    console.log(name, width);
  };
  try {
    await label('Email address').fill('owner@example.test');
    await label('Password').fill(password);
    const onceFailure = (path, status, json) =>
      p.route(
        (proxy ? webOrigins[1] : apiUrl) + path,
        async (route) => {
          const response = await route.fetch();
          await route.fulfill({ response, status, json });
        },
        { times: 1 },
      );
    await onceFailure('/admin/ai', 500, { error: { message: 'Unable to complete the request.' } });
    await click('Sign in');
    await p.getByText(/Check that the API is up to date/).waitFor();
    await navigate('Model Routing');
    await p.locator('.ai-grid').waitFor();
    const urls = await p.locator('#navigation a').evaluateAll((links) => links.map((a) => a.href));
    for (const url of [...urls, webOrigins[1] + '/ai']) {
      const response = await p.request.get(url);
      assert.equal(response.status(), 200, url);
      assert.match(response.headers()['content-type'], /text\/html/);
    }
    assert.equal((await p.request.get(webOrigins[1] + '/missing.js')).status(), 404);
    assert.equal(await p.locator('#toast').innerText(), '');
    assert.equal(new URL(p.url()).pathname, '/model-routing');
    if (upgrade) {
      await p.getByText('AI Engine is read-only').waitFor();
      assert.equal(await p.getByRole('button', { name: 'Save route' }).count(), 0);
      await snapshot(p, 'Engine-Upgrade');
      await upgrade();
      await click('Check again');
      await p.getByRole('button', { name: 'Save route' }).waitFor();
    }
    await p.reload();
    await p.locator('.ai-grid').waitFor();
    await onceFailure('/admin/ai', 200, { providers: [], routes: {} });
    await navigate('Model Library');
    await p.getByText(/Restart the API/).waitFor();
    await click('Reload');
    await p.locator('.ai-page').waitFor();
    await p.goBack();
    await p.locator('.ai-grid').waitFor();
    await p.goForward();
    await p.locator('.ai-page').waitFor();
    assert.equal(new URL(p.url()).pathname, '/model-library');
    await onceFailure('/admin/ai/requests', 503, { error: { message: 'Unavailable' } });
    await p.goto('http://127.0.0.1:8092/#ai');
    await p.getByText(/Recent requests couldn’t load/).waitFor();
    await p.locator('.ai-stats').waitFor();
    await click('Reload activity');
    await p.locator('.ai-stats').waitFor();
    assert.equal(p.url(), 'http://127.0.0.1:8092/');
    await p.goto('http://127.0.0.1:8092/#users');
    await view('Users');
    await p.setViewportSize({ width: 820, height: 844 });
    await snapshot(p, 'Workspace-Users-820');
    await p.setViewportSize({ width: 1360, height: 960 });
    assert.equal(new URL(p.url()).pathname, '/users');
    await account.click();
    await p.keyboard.press('Escape');
    assert.equal(await account.getAttribute('aria-expanded'), 'false');
    await account.click();
    await p.locator('#main h1').click();
    assert.equal(await account.getAttribute('aria-expanded'), 'false');
    await account.click();
    await p.locator('#accountMenu a').click();
    await view('System Settings');
    assert.equal(new URL(p.url()).pathname, '/system');
    await navigate('Overview');
    await view('Overview');
    const nav = [
      'Users',
      'AI Engine',
      'Topics & Sources',
      'Background Jobs',
      'Usage',
      'Integrations',
      'System Settings',
      'Audit Logs',
    ];
    for (const name of nav) {
      await navigate(name);
      await view(name);
      if (name === 'Users') {
        await p.locator('tr').filter({ hasText: 'staff@example.test' }).getByRole('button').click();
        await label('Role').selectOption('admin');
        await click('Save changes');
        await p
          .locator('tr')
          .filter({ hasText: 'staff@example.test' })
          .getByText('admin', { exact: true })
          .waitFor();
      }
      if (name === 'AI Engine') {
        const ready = async () => {
          await p.locator('.ai-page').waitFor();
          await p.waitForTimeout(120);
        };
        const shot = async (name, focus) => {
          await ready();
          for (const width of [1360, 820, 390, 320]) {
            await p.setViewportSize({ width, height: width === 1360 ? 960 : 844 });
            if (focus) await focus.evaluate((el) => el.scrollIntoView({ block: 'center' }));
            await p.waitForTimeout(65);
            await snapshot(p, 'Engine-' + name + '-' + width);
          }
          await p.setViewportSize({ width: 1360, height: 960 });
        };
        await click('Open Providers');
        await click('+ Add provider');
        await label('Provider type').selectOption('custom');
        await label('Base URL').fill('https://integration.example/v1');
        await p.locator('[name="name"]').fill('Contract test');
        await p.locator('[name="enabled"]').check();
        await label('Server credential').fill(secret());
        await click('Save changes');
        await p.getByRole('heading', { name: 'Contract test' }).waitFor();
        await click('Test connection');
        await p.getByText('625 models · 0 missing', { exact: false }).waitFor();
        await click('Refresh models');
        await click('+ Add model');
        const input = label('Model ID');
        assert.equal(await input.getAttribute('aria-expanded'), 'false');
        await input.fill('isolated');
        await p.getByRole('option', { name: /isolated-model/ }).waitFor();
        await shot('Suggestions');
        assert.equal(await p.locator('#modelOptions [role=option]').count(), 3);
        await input.press('ArrowDown');
        await input.press('Enter');
        assert.equal(await input.inputValue(), 'isolated-model');
        await p.locator('[name="0-name"]').fill('Local configuration check');
        assert.equal(await label('Input price · USD / 1M').inputValue(), '0.02');
        assert.equal(await label('Output price · USD / 1M').inputValue(), '0.03');
        assert.match(await p.locator('#modelPrice').innerText(), /Catalog .*0.02/);
        await shot('Selected');
        await click('Configure model');
        await click('Settings');
        await click('Close');
        await navigate('Providers');
        await click('Send test prompt');
        await label('Prompt').fill('Interface contract verification');
        await click('Send prompt');
        await p.getByText(/Isolated transport reply/).waitFor();
        assert.match(await p.locator('#reply').innerText(), /Input 9 · Output 3 · Estimated cost/);
        await snapshot(p, 'admin-InferenceContract');
        await label('Prompt').fill('Capacity test');
        await click('Send prompt');
        await p
          .locator('dialog')
          .getByText(/This model is at capacity/)
          .waitFor();
        await click('Close');
        await click('+ Add provider');
        await label('Provider type').selectOption('inferhub');
        await p.locator('[name="name"]').fill('InferHub');
        await label('Server credential').fill(secret());
        await p.locator('[name="enabled"]').check();
        await click('Save changes');
        await p.getByRole('heading', { name: 'InferHub' }).waitFor();
        await shot('Providers');
        await navigate('Model Library');
        await label('Provider').selectOption('inferhub');
        await click('+ Add model');
        await p.locator('#syncCatalog').click();
        await p.locator('#modelOptions').getByText(bareId, { exact: true }).waitFor();
        await input.fill(bareId);
        await input.press('ArrowDown');
        await input.press('Enter');
        assert.equal(await input.inputValue(), bareId);
        assert.match(await p.locator('#modelPrice').innerText(), /Listed in catalog · Price unavailable/);
        const pricing = label('InferHub pricing');
        assert.equal(await pricing.inputValue(), 'standard');
        assert.ok(await label('Streaming chat').isChecked());
        assert.ok(await label('Max input · USD / 1M').isDisabled());
        assert.ok(await label('Max output · USD / 1M').isHidden());
        assert.doesNotMatch(await p.locator('#modelPrice').innerText(), /At bid limits/);
        await click('Configure model');
        await p.locator('dialog').waitFor({ state: 'hidden' });
        await p.reload();
        await label('Provider').selectOption('inferhub');
        await p.locator('#libraryQuery').fill(bareId);
        const savedEntry = p.locator('.ai-entry').filter({ has: p.getByText(bareId, { exact: true }) });
        await savedEntry.getByRole('button', { name: 'Settings' }).waitFor();
        await snapshot(p, 'InferHub-Saved');
        await savedEntry.getByText(/Alias · availability/).waitFor();
        await savedEntry.locator('[data-action=ai-test]').click();
        await label('Prompt').fill('Interface contract verification');
        await click('Send prompt');
        await p
          .locator('#reply')
          .getByText(/HTTP 422 · model rejected/)
          .waitFor();
        await p
          .locator('#probeModel')
          .getByText(/Request rejected/)
          .waitFor();
        assert.doesNotMatch(await p.locator('#reply').innerText(), /Private validation message/);
        await shot('Validation');
        await click('Execution trace');
        await p
          .locator('dialog .ai-trace')
          .getByText(/HTTP 422 · model rejected/)
          .waitFor();
        await p.locator('dialog .ai-trace').getByText(/Sent max_tokens=1024 · stream=true/).waitFor();
        await shot('Validation-Trace');
        await click('Close');
        await navigate('Audit Logs');
        const rejection = p.locator('tr').filter({ hasText: 'provider rejected' }).first();
        await rejection.getByText('Test failed', { exact: true }).waitFor();
        await p.getByText('Catalog checked', { exact: true }).first().waitFor();
        await snapshot(p, 'Audit-Outcome');
        await p.setViewportSize({ width: 390, height: 844 });
        await snapshot(p, 'Audit-Outcome-Mobile');
        await rejection.getByRole('button', { name: 'Trace' }).click();
        await p
          .locator('dialog .ai-trace')
          .getByText(/Budget held/)
          .waitFor();
        await snapshot(p, 'Audit-Trace-Mobile');
        await click('Close');
        await p.setViewportSize({ width: 1360, height: 960 });
        await navigate('Model Library');
        await ready();
        await p.locator('#libraryQuery').fill('');
        // Reproduce the refusal, switch the same model to Standard, then verify it after reload.
        await label('Provider').selectOption('inferhub');
        await click('+ Add model');
        await input.fill(geminiId);
        await input.press('ArrowDown');
        await input.press('Enter');
        await pricing.selectOption('automatic');
        const modelTimeout = label('Timeout (ms)');
        assert.equal(await modelTimeout.inputValue(), '');
        assert.equal(await modelTimeout.getAttribute('placeholder'), 'Default · 60 s');
        for (const invalid of ['0', '249', '120001', '15000.5']) {
          await modelTimeout.fill(invalid);
          assert.equal(await modelTimeout.evaluate((el) => el.validity.valid), false);
        }
        await modelTimeout.fill('15000');
        assert.match(await p.locator('#modelPrice').innerText(), /At bid limits/);
        await shot('Automatic');
        await click('Configure model');
        await p.locator('dialog').waitFor({ state: 'hidden' });
        await ready();
        const gemini = p.locator('.ai-entry').filter({ has: p.getByText(geminiId, { exact: true }) });
        const testGemini = async () => {
          await gemini.locator('[data-action=ai-test]').click();
          await label('Prompt').fill('Berapa 1+1?');
          await click('Send prompt');
        };
        await testGemini();
        await p.locator('#reply').getByText(/no_capacity/).waitFor();
        await p.locator('#probeModel').getByText(/At capacity/).waitFor();
        await shot('NoCapacity');
        await click('Close');
        await gemini.getByRole('button', { name: 'Settings' }).click();
        assert.equal(await pricing.inputValue(), 'automatic');
        assert.equal(await modelTimeout.inputValue(), '15000');
        await modelTimeout.fill('');
        assert.ok(await modelTimeout.evaluate((el) => el.validity.valid));
        await pricing.selectOption('standard');
        assert.ok(await label('Max input · USD / 1M').isHidden());
        assert.doesNotMatch(await p.locator('#modelPrice').innerText(), /At bid limits/);
        await shot('Standard');
        await click('Save settings');
        await p.locator('dialog').waitFor({ state: 'hidden' });
        await p.reload();
        await ready();
        await gemini.getByRole('button', { name: 'Settings' }).click();
        assert.equal(await modelTimeout.inputValue(), '');
        await shot('Timeout', modelTimeout);
        await click('Close');
        await testGemini();
        await p.locator('#reply').getByText(/Hasil dari/).waitFor();
        assert.match(await p.locator('#reply').innerText(), /Input 9 · Output 122 · Reported cost/);
        await shot('Standard-Reply');
        await click('Execution trace');
        await p.locator('dialog .ai-trace').getByText(/Standard · No bid/).first().waitFor();
        await shot('Standard-Trace');
        await click('Close');
        await gemini.locator('[data-action=ai-test]').click();
        await label('Prompt').fill('Limit check');
        await click('Send prompt');
        await p.locator('#reply').getByText(/length limit without visible text/).waitFor();
        await p.locator('#probeModel').getByText(/Reply limit reached/).waitFor();
        await click('Execution trace');
        const trace = p.locator('dialog .ai-trace');
        await trace.getByText(/Finish reason · length/).waitFor();
        assert.match(await trace.innerText(), /Sent max_tokens=1024 · stream=true/);
        await shot('Reply-Limit', trace);
        await click('Close');
        for (const id of ['local/chat', 'local/backup']) {
          await click('+ Add model');
          await p.locator('#modelVendor').selectOption('inferhub');
          await input.fill(id);
          await input.press('Escape');
          await p.locator('[name="0-name"]').fill(id.endsWith('chat') ? 'Primary chat' : 'Backup chat');
          await pricing.selectOption(id.endsWith('chat') ? 'automatic' : 'fixed');
          assert.ok(await label('Max input · USD / 1M').isVisible());
          assert.equal(await label('Max input · USD / 1M').inputValue(), '0.2');
          await label('Max output · USD / 1M').fill('0.123456');
          await click('Configure model');
          await p.locator('dialog').waitFor({ state: 'hidden' });
          await ready();
        }
        await label('Provider').selectOption('');
        await shot('Library');
        await navigate('Model Routing');
        const choose = async (term) => {
          await label('Search models').fill(term);
          await click('Select');
        };
        await click('Choose primary model');
        await choose('isolated-model');
        await p.locator('.ai-rules summary').click();
        const limit = p.locator('.ai-step.primary [data-output-limit]');
        await label('Max output tokens').fill('64');
        assert.match(await limit.innerText(), /64 tokens · route/);
        await label('Max output tokens').fill('');
        assert.match(await limit.innerText(), /1,024 tokens · Model Library/);
        const routeTimeout = label('Route timeout (ms)');
        const timeoutSummary = p.locator('.ai-step.primary [data-timeout-limit]');
        assert.equal(await timeoutSummary.innerText(), 'Timeout · 60 s · Model Library');
        await routeTimeout.fill('90000');
        assert.equal(await timeoutSummary.innerText(), 'Timeout · 60 s · Model Library');
        await routeTimeout.fill('12000');
        assert.equal(await timeoutSummary.innerText(), 'Timeout · 12 s · route');
        await p.locator('.ai-rules summary').click();
        await click('+ Add fallback');
        await label('Search models').fill('isolated-fast');
        await click('Configure');
        assert.equal(await input.inputValue(), 'isolated-fast');
        await click('Configure model');
        await p.locator('#pickQuery').waitFor();
        assert.equal(await label('Search models').inputValue(), 'isolated-fast');
        await click('Select');
        await p.locator('.ai-step.primary').getByText('Local configuration check').waitFor();
        await click('Remove');
        await click('+ Add fallback');
        await choose('local/chat');
        await click('+ Add fallback');
        await choose('backup');
        await p.locator('[data-action=ai-up]:enabled').first().click();
        const backups = p.locator('.ai-step.backup');
        assert.match(await backups.first().innerText(), /local\/backup/);
        // Keep both drag handles in view even when cards grow with model metadata.
        await backups.last().scrollIntoViewIfNeeded();
        const handles = backups.locator('.ai-line b');
        await handles.first().dragTo(handles.last());
        assert.match(await backups.first().innerText(), /local\/chat/);
        await click('Disable');
        await click('Enable');
        await click('Save route');
        await p.getByText('Routing updated').waitFor();
        await p.reload();
        await p.locator('.ai-rules summary').click();
        assert.equal(await routeTimeout.inputValue(), '12000');
        await routeTimeout.fill('');
        assert.equal(await timeoutSummary.innerText(), 'Timeout · 60 s · Model Library');
        await click('Save route');
        await p.getByText('Routing updated').waitFor();
        await p.reload();
        await p.locator('.ai-rules summary').click();
        assert.equal(await routeTimeout.inputValue(), '');
        assert.equal(await timeoutSummary.innerText(), 'Timeout · 60 s · Model Library');
        await p.locator('.ai-rules summary').click();
        await p.locator('#toast').filter({ hasText: 'Routing updated' }).waitFor({ state: 'hidden' });
        await shot('Routing');
        await p.locator('.ai-step.primary [data-action=ai-pick]').click();
        await label('Search models').fill('chat');
        await shot('Picker');
        await click('Close');
        await click('▷ Simulate route');
        await click('Simulate');
        await p.getByText(/→ fallback/).waitFor();
        await click('Close');
        await navigate('Playground');
        await click('+ Select model');
        await choose('isolated-model');
        await click('+ Select model');
        await choose('isolated-fast');
        await label('Prompt').fill('Compare');
        await click('Run comparison');
        await p.locator('#results article').nth(1).waitFor();
        await shot('Comparison');
        await label('Run mode').selectOption('assistant_chat');
        await label('Prompt').fill('Browser test');
        await click('Run saved route');
        await p.getByText(/Isolated transport reply/).waitFor();
        await shot('Playground');
        await click('Execution trace');
        await p.locator('dialog .ai-trace').waitFor();
        await click('Close');
        await navigate('Request Logs');
        await p.locator('.ai-log').first().waitFor();
        assert.equal(await p.locator('.ai-log[open]').count(), 0);
        await shot('Logs');
        await p.locator('.ai-log summary').first().click();
        await p.locator('.ai-log[open] .ai-trace').waitFor();
        await shot('Trace');
        const download = p.waitForEvent('download');
        await click('Export CSV');
        const file = await download;
        const csv = fs.readFileSync(await file.path(), 'utf8');
        assert.match(csv, /PROVIDER_SATURATED/);
        assert.match(csv, /standard/);
        assert.match(csv, /automatic/);
        assert.doesNotMatch(csv, /Isolated transport reply|Capacity test|Interface contract verification|Hasil dari|Berapa/);
        await navigate('Usage & Costs');
        await p.locator('#group').selectOption('date');
        await click('Apply');
        await shot('Costs');
        await navigate('AI Engine');
        await shot('Overview');
        await p.setViewportSize({ width: 820, height: 844 });
        assert.equal(
          await p.locator('.ai-page table').evaluate((table) => getComputedStyle(table).display),
          'block',
        );
        await p.setViewportSize({ width: 1360, height: 720 });
        await account.click();
        await snapshot(p, 'Menu-Short');
        await p.keyboard.press('Escape');
        await p.setViewportSize({ width: 390, height: 844 });
        await click('Navigation');
        await snapshot(p, 'Navigation-390');
        await p.keyboard.press('Escape');
        await logout(390);
        await label('Email address').fill('owner@example.test');
        await label('Password').fill(password);
        await click('Sign in');
        await p.setViewportSize({ width: 1360, height: 960 });
        await ready();
        await logout(1360);
        await label('Email address').fill('owner@example.test');
        await label('Password').fill(password);
        await click('Sign in');
        await ready();
        await navigate('Overview');
        await view('Overview');
      }
      if (name === 'Topics & Sources') {
        await click('Add topic');
        await label('Canonical topic name').fill('Software Engineering Practices');
        await label('Aliases (comma-separated)').fill('Software Practices');
        await click('Save changes');
        await p.getByText('Software Engineering Practices', { exact: true }).waitFor();
        await click('Merge topics');
        await label('Move from').selectOption({ label: 'Software Engineering Practices' });
        await label('Keep topic').selectOption({ label: 'Software Engineering' });
        await click('Preview merge');
        await p.getByText('Review merge').waitFor();
        await p.getByRole('button', { name: 'Confirm merge', exact: true }).waitFor();
        await p.waitForTimeout(250);
        await snapshot(p, 'admin-merge');
        await click('Confirm merge');
        await p.getByText('Topics merged').waitFor();
        if (adminOnly) {
          await click('Set up feeds');
          await p.getByRole('heading', { name: 'Set up feeds' }).waitFor();
          assert.equal(await p.locator('.feed-option input:checked').count(), 4);
          for (const width of [1360, 390, 320]) {
            await p.setViewportSize({ width, height: 844 });
            await snapshot(p, 'admin-feeds-' + width);
            assert.ok(await p.locator('.drawer-content').evaluate((node) => node.scrollWidth <= node.clientWidth + 1));
          }
          await click('Connect selected');
          await p.getByText('3 of 4 connected this run.', { exact: false }).waitFor();
          assert.equal(await p.locator('.feed-option input:checked').count(), 1);
          await click('Retry selected');
          await p.getByText('1 of 1 connected this run.', { exact: false }).waitFor();
          assert.equal(await p.getByText('Connected · 1 recent article', { exact: true }).count(), 4);
          await p.setViewportSize({ width: 1360, height: 960 });
          await snapshot(p, 'admin-feeds-result');
          await click('Done');
          await p.locator('tr').filter({ hasText: 'Cloud Computing' }).getByText('ready').waitFor();
        }
        await click('Sources');
        await p.getByText('Information sources').waitFor();
      }
      if (name === 'Background Jobs') {
        await p
          .locator('tr')
          .filter({ hasText: 'Briefing dispatcher' })
          .getByRole('button', { name: 'Run now' })
          .click();
        await p.getByText(/Queued for the next worker/).waitFor();
        await p.getByText('Manual run queued').first().waitFor();
        await p.waitForTimeout(250);
        await snapshot(p, 'admin-queued');
        await tick();
        await click('Execution history');
        await p.getByText('Manual', { exact: true }).first().waitFor();
      }
      if (name === 'Integrations') {
        await click('Disable Lapse');
        await p.getByRole('button', { name: 'Enable Lapse' }).waitFor();
        await p.waitForTimeout(250);
        await snapshot(p, 'admin-disabled');
        await click('Enable Lapse');
        await p.getByRole('button', { name: 'Disable Lapse' }).waitFor();
      }
      if (name === 'System Settings') {
        await label('Default local time').fill('07:13');
        await click('Save configuration');
        await p.getByText('Changes saved').waitFor();
      }
    }
    await p.setViewportSize({ width: 375, height: 844 });
    for (const name of ['Overview', ...nav]) {
      await navigate(name);
      await view(name, 375);
    }
    await logout(375);
    await label('Email address').waitFor();
    assert.deepEqual(errors, []);
  } catch (e) {
    console.log(errors);
    if (output) await p.screenshot({ path: path.join(output, 'failure.png') });
    throw e;
  } finally {
    await p.close();
  }
}

async function mobile(browser, dispatch) {
  for (const [width, colorScheme] of [
    [320, 'dark'],
    [360, 'dark'],
    [375, 'dark'],
    [390, 'light'],
    [430, 'dark'],
    [320, 'light'],
    [360, 'light'],
    [375, 'light'],
    [390, 'dark'],
    [430, 'light'],
  ]) {
    if ((readerOnly || personalContext) && ![320, 390].includes(width)) continue;
    if(contract && width!==390) continue;
    if (process.env.JARVIS_UI_WIDTH && width !== Number(process.env.JARVIS_UI_WIDTH)) continue;
    const page = await isolatedPage(browser, {
      viewport: { width, height: 844 },
      colorScheme,
      isMobile: true,
      reducedMotion: 'reduce',
      deviceScaleFactor: 1,
      hasTouch: true,
    });
    let token;
    const errors = [];
    let requests = 0;
    page.setDefaultTimeout(7000);
    page.on('request', (r) => {
      if (r.url().endsWith('channels/recommendations')) requests++;
    });
    try {
      page.on('pageerror', (error) => errors.push(error.message));
      page.on('console', (message) => {
        if (message.text().includes('Unexpected text node')) errors.push(message.text());
      });
      await page.route('http://127.0.0.1:3102/auth/register', async (route) => {
        const registration = await route.fetch();
        const { accessToken } = await registration.json();
        if (accessToken) {
          token = accessToken;
          const preference = await page.request.patch('http://127.0.0.1:3102/preferences', {
            headers: { Authorization: 'Bearer ' + accessToken },
            data: { theme: colorScheme },
          });
          assert.equal(preference.status(), 200);
        }
        await route.fulfill({ response: registration });
      });
      await page.goto(webOrigins[0]);
      const button = (name) => page.getByRole('button', { name, exact: true }).last();
      const visible = (label) =>
        page.getByText(label, { exact: true }).last().waitFor({ state: 'visible', timeout: 12000 });
      const fit = async () =>
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), true);
      await button('Get started').waitFor();
      await snapshot(page, 'mobile-welcome-' + width);
      await button('Get started').click();
      await page.getByLabel('Preferred name').fill('Mobile Editor');
      await page.getByLabel('Email address').fill('jarvis-' + randomBytes(5).toString('hex') + '@example.test');
      await page.getByLabel('Password', { exact: true }).fill(password);
      await button('Create account').click();
      await visible('About you');
      const expectedBackground = colorScheme === 'dark' ? 'rgb(12, 17, 28)' : 'rgb(246, 248, 253)';
      await page.waitForFunction(
        (expected) =>
          Array.from(document.querySelectorAll('#root div')).some((node) => {
            const rect = node.getBoundingClientRect();
            return (
              rect.width >= innerWidth - 1 &&
              rect.height >= innerHeight / 2 &&
              getComputedStyle(node).backgroundColor === expected
            );
          }),
        expectedBackground,
        { timeout: 10000 },
      );
      const snap = async (section) => {
        await page.waitForTimeout(350);
        await fit();
        await snapshot(page, 'mobile-' + section + '-' + width + '-' + colorScheme);
      };
      const toggle = (name) => page.getByRole('switch', { name, exact: true }).last();
      const field = (name) => page.getByLabel(name, { exact: true }).last();
      await button('Occupation status, Working professional').click();
      await button('Student').click();
      await field('Field of study').fill('CS');
      await button('Computer Science').click();
      await button('Occupation status, Student').click();
      await button('Working professional').click();
      await field('Job title').fill('soft eng');
      await button('Software Engineer').click();
      assert.equal(await toggle('AI topic suggestions').count(), 0);
      await field('Other interests (optional)').fill('Photography');
      await field('Other interests (optional)').press('Enter');
      await snap('background');
      await button('Continue').click();
      await visible('Choose your topics');
      assert.ok(await button('Continue').isDisabled());
      await button('Select Software Engineering').click();
      if (personalContext) {
        const tab = (name) => page.getByRole('tab', { name, exact: true }).last();
        let briefings = 0;
        page.on('request', (request) => {
          if (request.url() === apiUrl + '/briefings/latest' && request.method() === 'GET') briefings++;
        });
        await page.route(apiUrl + '/automations', (route) => route.fulfill({
          status: 503,
          headers: { 'Access-Control-Allow-Origin': webOrigins[0], 'Access-Control-Allow-Credentials': 'true' },
          json: { error: { code: 'TEMPORARY_ERROR', message: 'Try again.' } },
        }), { times: 1 });
        await button('Continue').click();
        await button('Open Home').click();
        await button('Open daily briefing').waitFor();
        await button('Retry automations').waitFor();
        await snap('home-retry');
        assert.ok(briefings > 0);
        const initial = briefings;
        const recovered = page.waitForResponse((response) =>
          response.url() === apiUrl + '/automations' && response.status() === 200);
        await button('Retry automations').click();
        await recovered;
        await button('Retry automations').waitFor({ state: 'hidden' });
        await snap('home-recovered');
        assert.equal(briefings, initial);
        await tab('Assistant').click();
        const ask = async (prompt, sources) => {
          await field('Message JARVIS').fill(prompt);
          await button('Send message').click();
          await visible('Used context from ' + sources + '.');
          await button('Send message').waitFor();
        };
        await ask('hobi saya apa dan saya follow apa aja', 'Radar Following, interests');
        await snap('assistant-lists');
        await ask('saya ada follow radar apa aja', 'Radar Following');
        await tab('Settings').click();
        await button('Memory').click();
        await visible('No saved notes yet');
        assert.equal(await button('Clear all memories').count(), 0);
        await snap('memory-empty');
        await field('Search memories').fill('unrelated');
        await button('Add a memory').click();
        await field('Memory note').fill('Hobi saya bermain catur');
        await button('Interest').click();
        await button('Save memory').click();
        await visible('Hobi saya bermain catur');
        await button('Clear all memories').waitFor();
        await snap('memory-confirmed');
        await button('Go back').click();
        await tab('Assistant').click();
        await button('Start new conversation').click();
        await visible('What’s on your mind?');
        await ask('apa hobi saya?', 'interests, personal memory');
        await snap('assistant-memory');
        assert.deepEqual(errors, []);
        console.log(width, colorScheme, 'Home retry, Assistant context and personal memory passed');
        continue;
      }
      if (contract) {
        await button('Continue').click();
        await button('Open Home').click();
        const tab = name=>page.getByRole('tab',{name,exact:true}).last();
        await contract.journey({page,button,field,toggle,visible,snap,tab,apiUrl,web:webOrigins[0]});
        assert.deepEqual(errors,[]);
        console.log(width,colorScheme,'Lapse isolated transport passed');
        continue;
      }
      if (unconfigured) {
        await button('Continue').click();
        await visible('Daily briefing');
        await button('Open Home').click();
        const tab = (name) => page.getByRole('tab', { name, exact: true }).last();
        await tab('Assistant').click();
        await button('Check provider again').waitFor();
        await snap('no-provider');
        await tab('Settings').click();
        await button('Lapse').click();
        await visible('Setup required');
        await button('Check setup').click();
        await visible('Setup required');
        assert.equal(await button('Connect Lapse').count(), 0);
        await snap('no-lapse');
        assert.deepEqual(errors, []);
        console.log(width, colorScheme, 'unconfigured passed');
        continue;
      }
      await snap('topics');
      await button('Discover more').click();
      await button('Previous recommendations').waitFor();
      await snap('batch2');
      await button('Previous recommendations').click();
      await button('Discover more').click();
      await button('Previous recommendations').waitFor();
      await button('Previous recommendations').click();
      await button('Deselect Software Engineering').waitFor();
      assert.equal(requests, 2);
      await field('Search or add a topic').fill('AI');
      await button('Select Artificial Intelligence').click();
      await field('Search or add a topic').fill('Japanese Architecture');
      await button('Add topic').or(button('Select Japanese Architecture')).first().click();
      await button('Your topics · 3').click();
      await snap('selection');
      await button('Remove Artificial Intelligence').click();
      await button('Your topics · 2').click();
      assert.equal(await toggle('Find new public sources').count(), 0);
      await button('Continue').click();
      await visible('Daily briefing');
      await button('Previous step').click();
      await button('Your topics · 2').waitFor();
      assert.equal(requests, 2);
      await button('Continue').click();
      await toggle('Daily briefing').click();
      assert.equal(await field('Delivery time (24-hour)').count(), 0);
      await snap('off');
      await toggle('Daily briefing').click();
      await button('Choose hour and minute').click();
      await button('Hour 07').click();
      await button('Minute 13').click();
      await button('Close time picker').click();
      await page
        .getByRole('button', { name: /Choose time zone/ })
        .last()
        .click();
      await field('Search time zones').fill('new york');
      await button('America/New_York').click();
      await snap('briefing');
      await button('Open Home').click();
      await button('Open daily briefing').waitFor();
      assert.ok(page.url().endsWith('/home'));
      await snap('home');
      await page.getByRole('tab',{name:'Radar',exact:true}).last().click();
      await visible('Finding your first stories');
      await snap('radar');
      assert.ok(page.url().endsWith('/radar'));
      const tab = (name) => page.getByRole('tab', { name, exact: true }).last();
      for (const name of ['Home','Assistant','Radar','Settings']) await tab(name).waitFor();
      await page.getByText('Following', { exact: true }).last().click();
      await visible('Software Engineering');
      await visible('Japanese Architecture');
      await snap('following');
      await page.getByText('Explore', { exact: true }).last().click();
      await button('Topics').waitFor();
      assert.ok((await button('Topics').boundingBox()).y < (await field('Search or add a topic').boundingBox()).y);
      await snap('directory');
      if (readerOnly) {
        const position = (await tab('Explore').boundingBox()).y;
        const search = field('Search or add a topic');
        const start = (await search.boundingBox()).y;
        await page.mouse.move(width / 2, 520);
        await page.mouse.wheel(0, 560);
        await page.waitForFunction((y) =>
          document.querySelector('input[aria-label="Search or add a topic"]')?.getBoundingClientRect().top < y - 100, start);
        assert.equal((await tab('Explore').boundingBox()).y, position);
        await snap('scrolled');
        await button('Search topics').click();
        assert.ok(await search.evaluate(node => document.activeElement === node));
        await tab('Following').click();
        await tab('Explore').click();
      }
      await button('Latest').click();
      await button('Sources').click();
      await button('Topics').click();
      await field('Search or add a topic').fill('AI');
      if (width === 390) {
        let rollback = false;
        const refuse = async (route) => {
          if (route.request().method() !== 'POST') return route.fallback();
          rollback = true;
          await route.fulfill({ status: 503, json: { message: 'Retry follow' } });
        };
        await page.route(apiUrl + '/channels', refuse);
        await button('Follow Artificial Intelligence').click();
        await button('Follow Artificial Intelligence').waitFor();
        await page.unroute(apiUrl + '/channels', refuse);
        assert.ok(rollback);
      }
      await button('Follow Artificial Intelligence').click();
      await button('Unfollow Artificial Intelligence').waitFor();
      await snap('explore');
      await page.getByRole('tab', { name: 'For You' }).click();
      await visible('Small language models on mobile devices');
      if (readerOnly || width === 390) {
        await button('Read Small language models on mobile devices').click();
        await visible('Reader');
        await snap('reader');
        await button('Go back').click();
      }
      await button('Save article, Small language models on mobile devices').click();
      await button('Remove from saved, Small language models on mobile devices').waitFor();
      await snap('feed');
      if (readerOnly) {
        assert.deepEqual(errors, []);
        console.log(width, colorScheme, 'Radar and Reader passed');
        continue;
      }
      if (width === 390) {
        await tab('Explore').click();
        await field('Search or add a topic').fill('AI');
        await button('Unfollow Artificial Intelligence').click();
        await button('Unfollow').waitFor();
        await snap('unfollow');
        await button('Unfollow').click();
        await button('Follow Artificial Intelligence').waitFor();
        await tab('Saved').click();
        await visible('Small language models on mobile devices');
        await snap('saved-unfollowed');
        await tab('Explore').click();
        await field('Search or add a topic').fill('AI');
        await button('Follow Artificial Intelligence').click();
        await button('Unfollow Artificial Intelligence').waitFor();
      }
      await tab('Saved').click();
      await visible('Small language models on mobile devices');
      await snap('saved');
      await button('Remove from saved, Small language models on mobile devices').click();
      await visible('Nothing saved yet');
      await snap('empty');
      const headers = { Authorization: 'Bearer ' + token };
      const connect = await page.request.post(apiUrl + '/plugins/lapse/connect', {
        headers,
        data: { mode: 'mock' },
      });
      assert.equal(connect.status(), 200);
      for (const scope of ['items:read', 'briefing:read']) {
        const grant = await page.request.patch(apiUrl + '/plugins/lapse/permissions/' + encodeURIComponent(scope), {
          headers,
          data: { granted: true },
        });
        assert.equal(grant.status(), 200);
      }
      await tab('Home').click();
      await button('Open daily briefing').click();
      await button('History').waitFor();
      await snap('briefing-home');
      await Promise.all([
        page.waitForResponse((r) => r.url() === apiUrl + '/briefings/refresh' && r.status() === 202),
        button('Get briefing now').click(),
      ]);
      await dispatch();
      await button('Go back').click();
      await button('Open daily briefing').click();
      await visible('Upcoming expirations');
      await visible('Your Radar');
      await snap('ready');
      await button('Go back').click();
      await snap('home-ready');
      await tab('Assistant').click();
      await snap('assistant');
      if (width === 390) {
        await field('Message JARVIS').fill('Show my Lapse items');
        await button('Send message').click();
        await visible('List expiration items');
        await snap('chat');
      }
      await tab('Settings').click();
      await visible('Manage your account');
      await snap('settings-home');
      if (width === 390) {
        await button('Devices and sessions').click();
        await page.getByText(/This device · Expires/).last().waitFor();
        await snap('sessions');
        await button('Go back').click();
        await button('Automations').click();
        await button('New monitor').click();
        await button('Software Engineering').click();
        await field('Check time (HH:mm)').fill('09:17');
        await button('Create monitor').click();
        await button('Pause').click();
        await button('Resume').click();
        await button('Pause').waitFor();
        await snap('monitors');
        await button('Delete').click();
        await button('Delete monitor').click();
        await button('New monitor').waitFor();
        await button('Go back').click();
        await button('Manage your account').click();
        await button('Edit profile').click();
        await field('Preferred name').fill('Updated Editor');
        await snap('profile');
        await button('Save profile').click();
        await button('Edit profile').waitFor();
        await page.goto(webOrigins[0]);
        await tab('Settings').click();
        await visible('Updated Editor');
      }
      await page.getByText('Daily briefing', { exact: true }).last().click();
      await visible('Schedule');
      await toggle('Daily briefing').click();
      await button('Cancel').click();
      assert.equal(await field('Delivery time (24-hour)').inputValue(), '07:13');
      await field('Delivery time (24-hour)').fill('08:45');
      await button('Save delivery time').click();
      await visible('Fixed time zone');
      await snap('settings');
      await page.goto(webOrigins[0]);
      await tab('Settings').click();
      await visible('Manage your account');
      await snap('settings-home');
      await page.getByText('Daily briefing', { exact: true }).last().click();
      await button('Choose time zone, America/New_York').waitFor();
      assert.equal(await field('Delivery time (24-hour)').inputValue(), '08:45');
      await page.goto(webOrigins[0]);
      await button('Open Voice Mode').click();
      await snap('voice');
      await page.goto(webOrigins[0]);
      await tab('Settings').click();
      await button('Lapse').click();
      await visible('Manage permissions');
      await snap('lapse');
      if (width === 390) {
        await button('Disconnect Lapse').click();
        await button('Disconnect').waitFor();
        await snap('disconnect');
        await button('Disconnect').click();
        await visible('Expiration dates');
        await page.goto(webOrigins[0]);
        await tab('Home').click();
      await button('Open daily briefing').click();
        await visible('Your Radar');
        assert.equal(await page.getByText('Upcoming expirations', { exact: true }).count(), 0);
        await snap('after-disconnect');
      }
      await page.goto(webOrigins[0]);
      await tab('Settings').click();
      if (width === 390) {
        await button('Privacy & data').click();
        await visible('Manage memories');
        await snap('privacy');
        await button('Go back').click();
      }
      await page.getByText('Appearance', { exact: true }).last().click();
      const theme = (name) => page.getByRole('radio', { name, exact: true }).last();
      await theme('System').click();
      await page.getByRole('radio', { name: 'System', checked: true }).waitFor();
      await snap('appearance');
      const opposite = colorScheme === 'dark' ? 'Light' : 'Dark';
      await theme(opposite).click();
      await page.getByRole('radio', { name: opposite, checked: true }).waitFor();
      await page.waitForTimeout(400);
      if (width === 430) {
        await page.addStyleTag({ content: '[dir="auto"]{font-size:125%!important;line-height:1.45!important}' });
        await snap('enlarged');
      }
      await theme('System').click();
      await page.getByRole('radio', { name: 'System', checked: true }).waitFor();
      await button('Go back').click();
      await page.getByText('Manage your account', { exact: true }).last().click();
      await button('Delete account').click();
      await field('Current password').waitFor();
      await snap('account');
      await field('Current password').fill(password);
      await button('Permanently delete account').click();
      await button('Get started').waitFor();
      assert.deepEqual(errors, []);
      console.log(width, colorScheme, 'passed');
    } catch (error) {
      console.log(page.url(),errors);
      await snapshot(page, 'mobile-failure');
      throw error;
    } finally {
      await page.close();
    }
  }
}

run().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
