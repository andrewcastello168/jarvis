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
const adminOnly = process.argv.includes('--admin-only');
const unconfigured = process.argv.includes('--unconfigured');
const config = readConfig({
  JARVIS_AI_MODE: adminOnly || unconfigured ? 'disabled' : 'mock',
  JARVIS_LAPSE_MODE: adminOnly || unconfigured ? 'disabled' : 'mock',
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
  const savedRequest = http.providerRequest;
  // Test the complete browser → Nest → ledger path without sending a key outside the test.
  http.providerRequest = async (url, init) => {
    assert.ok(url.startsWith('https://integration.example/v1/'));
    if (url.endsWith('/models')) return Response.json({ data: [{ id: 'isolated-model' }, { id: 'catalog-entry' }] });
    const payload = JSON.parse(init.body);
    assert.equal(payload.model, 'isolated-model');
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
    await db.migrate.latest();
    app = await createApp(db, config, true);
    await app.listen(3102, '127.0.0.1');
    await serve(process.env.JARVIS_TEST_WEB_DIST || 'apps/mobile/dist', 8091);
    await serve('apps/admin/dist', 8092);
    const auth = app.get(api('./dist/auth').AuthService);
    const email = 'owner@example.test';
    const owner = await auth.register({ email, displayName: 'Owner', password });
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
      await mobile(browser, () => app.get(JobRunner).dispatch('proactive', AbortSignal.timeout(10000), owner.userId));
    }
    if (!unconfigured)
      await consoleUi(browser, () => app.get(JobRunner).dispatch('proactive', AbortSignal.timeout(10000)));
  } finally {
    http.providerRequest = savedRequest;
    await browser?.close();
    for (const server of servers) server.close();
    await app?.close();
    await db.destroy();
    await admin.raw('drop schema if exists ?? cascade', [schema]);
    await admin.destroy();
  }
}

async function consoleUi(browser, tick) {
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
    await click('Sign in');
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
      await p.getByRole('link', { name, exact: true }).click();
      await view(name);
      if (name === 'Users') {
        await p.locator('tr').filter({ hasText: 'staff@example.test' }).getByRole('button').click();
        await label('Role').selectOption('admin');
        await click('Save changes');
        await p.locator('tr').filter({ hasText: 'staff@example.test' }).getByText('admin', { exact: true }).waitFor();
      }
      if (name === 'AI Engine') {
        await click('Add provider');
        await label('Provider type').selectOption('custom');
        await label('Base URL').fill('https://integration.example/v1');
        await p.locator('[name="name"]').fill('Contract test');
        await p.locator('[name="enabled"]').check();
        await label('Server credential').fill(secret());
        await snapshot(p, 'admin-Provider1360');
        await click('Add model');
        await label('Model identifier').fill('isolated-model');
        await p.locator('[name="0-name"]').fill('Local configuration check');
        await p.locator('[name="0-inputMicrosPerMillion"]').fill('20000');
        await p.locator('[name="0-outputMicrosPerMillion"]').fill('30000');
        await click('Save changes');
        await p.getByRole('heading', { name: 'Contract test' }).waitFor();
        await click('Test connection');
        await p.getByRole('button', { name: 'Refresh models' }).waitFor();
        await click('Refresh models');
        await p.getByText('Available models', { exact: true }).waitFor();
        assert.equal(await label('Model identifier').inputValue(), 'catalog-entry');
        await click('Close');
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
        await snapshot(p, 'admin-Providers1360');

        await click('Add provider');
        await label('Provider type').selectOption('inferhub');
        await p.locator('[name="name"]').fill('InferHub');
        await label('Server credential').fill(secret());
        await p.locator('[name="enabled"]').check();
        await click('Add model');
        await label('Model identifier').fill('local/chat');
        await p.locator('[name="0-name"]').fill('Local configuration check');
        const automatic = label('Start low and raise only if needed');
        assert.ok(await automatic.isChecked());
        assert.equal(await p.locator('.bids details').getAttribute('open'), null);
        await automatic.scrollIntoViewIfNeeded();
        await snapshot(p, 'admin-AdaptiveBids');
        await click('Save changes');
        await p.getByRole('heading', { name: 'InferHub' }).waitFor();
        await p.locator('button[data-value="inferhub"]').filter({ hasText: 'Configure' }).click();
        assert.ok(await automatic.isChecked());
        await p.locator('.bids summary').click();
        assert.equal(await label('Max input · USD / 1M').inputValue(), '0.2');
        assert.equal(await label('Max output · USD / 1M').inputValue(), '0.8');
        await p.setViewportSize({ width: 375, height: 812 });
        await p.locator('.bids').evaluate((el) => el.scrollIntoView({ block: 'center' }));
        await snapshot(p, 'admin-AdaptiveBids375');
        await p.setViewportSize({ width: 1360, height: 960 });
        await label('Max output · USD / 1M').fill('0.123456');
        await automatic.uncheck();
        await click('Save changes');
        await p.locator('dialog').waitFor({ state: 'hidden' });
        await p.locator('button[data-value="inferhub"]').filter({ hasText: 'Configure' }).click();
        assert.equal(await automatic.isChecked(), false);
        await p.locator('.bids summary').click();
        assert.equal(await label('Max output · USD / 1M').inputValue(), '0.123456');
        await click('Close');
        for (const name of ['Models', 'Default settings', 'Request logs', 'Usage']) {
          await click(name);
          if (name === 'Request logs') {
            await p.locator('tr').filter({ hasText: 'PROVIDER_SATURATED' }).getByText('No debit recorded').waitFor();
          }
          await p.waitForTimeout(200);
          await snapshot(p, 'admin-Engine-' + name.replaceAll(' ', '-'));
        }
        await click('Model routing');
        await click('Edit route');
        await label('Provider and model').selectOption('off');
        await click('Save changes');
        await p.locator('dialog').waitFor({ state: 'hidden' });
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
      await p.getByRole('combobox', { name: 'Management' }).selectOption({ label: name });
      await view(name, 375);
    }
    await p.getByRole('button', { name: 'Sign out', exact: true }).last().click();
    await label('Email address').waitFor();
    assert.deepEqual(errors, []);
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
      if (unconfigured) {
        await button('Continue').click();
        await visible('Daily briefing');
        await button('Open Radar').click();
        const tab = (name) => page.getByRole('tab', { name, exact: true }).last();
        await tab('Assistant').click();
        await button('Check provider again').waitFor();
        await snap('no-provider');
        await tab('Settings').click();
        await button('Lapse').click();
        await visible('Connection unavailable');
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
      await button('Open Radar').click();
      await visible('Finding your first stories');
      await snap('radar');
      assert.ok(page.url().endsWith('/radar'));
      const tab = (name) => page.getByRole('tab', { name, exact: true }).last();
      for (const name of ['Radar', 'Briefing', 'Assistant', 'Settings']) await tab(name).waitFor();
      await page.getByText('Following', { exact: true }).last().click();
      await visible('Software Engineering');
      await visible('Japanese Architecture');
      await snap('following');
      await page.getByText('Explore', { exact: true }).last().click();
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
      if (width === 390) {
        await button('Read Small language models on mobile devices').click();
        await visible('Reader');
        await snap('reader');
        await button('Go back').click();
      }
      await button('Save article, Small language models on mobile devices').click();
      await button('Remove from saved, Small language models on mobile devices').waitFor();
      await snap('feed');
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
      const connect = await page.request.post(apiUrl + '/plugins/lapse/connect', { headers, data: { mode: 'mock' } });
      assert.equal(connect.status(), 200);
      for (const scope of ['items:read', 'briefing:read']) {
        const grant = await page.request.patch(apiUrl + '/plugins/lapse/permissions/' + encodeURIComponent(scope), {
          headers,
          data: { granted: true },
        });
        assert.equal(grant.status(), 200);
      }
      await tab('Briefing').click();
      await button('History').waitFor();
      await snap('briefing-home');
      await Promise.all([
        page.waitForResponse((r) => r.url() === apiUrl + '/briefings/refresh' && r.status() === 202),
        button('Get briefing now').click(),
      ]);
      await dispatch();
      await tab('Radar').click();
      await tab('Briefing').click();
      await visible('Upcoming expirations');
      await visible('Your Radar');
      await snap('ready');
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
        await tab('Briefing').click();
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
