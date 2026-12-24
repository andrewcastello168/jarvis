// Isolated provider boundary for the browser test. No external authorization or real records.
const assert = require('node:assert/strict');
const { randomBytes, randomUUID, createHash } = require('node:crypto');
const secret = () => randomBytes(32).toString('hex');
const origin = 'https://lapse.example';
const settings = {
  JARVIS_LAPSE_MODE: 'live',
  JARVIS_LAPSE_ORIGIN: origin,
  JARVIS_LAPSE_CLIENT_ID: 'test-web',
  JARVIS_LAPSE_CLIENT_SECRET: secret(),
  JARVIS_LAPSE_REDIRECT_URI: 'https://jarvis.example/plugins/lapse/callback',
};
function fixture() {
  const access = secret();
  let challenge,
    expectedScope,
    record,
    count = 0;
  async function issuer(issuer, path, _signal, token, form, _basic, write) {
    assert.equal(issuer, origin);
    if (path === '/oauth/token') {
      assert.equal(createHash('sha256').update(form.get('code_verifier')).digest('base64url'), challenge);
      return {
        status: 200,
        data: { token_type: 'Bearer', scope: expectedScope, access_token: access, expires_in: 600 },
      };
    }
    if (path === '/oauth/revoke') {
      assert.equal(form.get('token'), access);
      return { status: 200 };
    }
    assert.equal(token, access);
    if (path === '/integrations/v1/identity') return { status: 200, data: { issuer, subject: secret() } };
    if (path.startsWith('/integrations/v1/categories?kind=EVENT'))
      return { status: 200, data: { items: [{ id: 15, name: 'Personal reminders' }], nextCursor: null } };
    if (write) {
      assert.equal(path, '/integrations/v1/items');
      assert.equal(write.method, 'POST');
      assert.equal(write.body.itemKind, 'EVENT');
      assert.equal(write.body.event.startDate, '2032-06-03');
      assert.equal(write.body.mcId, 15);
      assert.equal(count++, 0);
      const id = randomUUID(),
        version = secret();
      record = {
        id,
        version,
        itemKind: 'EVENT',
        repeatMode: 'ONCE',
        name: write.body.itemName,
        category: 'Personal reminders',
        categoryId: 15,
        event: {
          ...write.body.event,
          startTime: null,
          durationSeconds: null,
          durationDays: 1,
          reminderTime: null,
          foldPolicy: 'EARLIER',
          location: null,
          meetingUrl: null,
        },
        currentOccurrences: [],
        nextOccurrence: { startDate: '2032-06-03', endDate: '2032-06-03' },
      };
      return { status: 201, data: { id, version }, etag: '"' + version + '"' };
    }
    assert.ok(path.startsWith('/integrations/v1/items/' + record.id));
    return { status: 200, data: record, etag: '"' + record.version + '"' };
  }
  async function journey({ page, button, field, toggle, visible, snap, tab, apiUrl, web }) {
    record = null;
    count = 0;
    await tab('Settings').click();
    await button('Lapse').click();
    await button('Connect Lapse').click();
    await toggle('Create reminders and expirations').click();
    await snap('grant');
    await page.context().route(origin + '/**', (r) => r.abort());
    const response = page.waitForResponse((r) => r.url() === apiUrl + '/plugins/lapse/connect');
    await button('Allow access').click();
    const url = new URL((await (await response).json()).authorizationUrl);
    challenge = url.searchParams.get('code_challenge');
    expectedScope = url.searchParams.get('scope');
    assert.equal(expectedScope, 'items:read items:create');
    const callback = await page.request.get(
      apiUrl +
        '/plugins/lapse/callback?' +
        new URLSearchParams({ state: url.searchParams.get('state'), iss: origin, code: secret() }),
    );
    assert.equal(callback.status(), 200);
    await page.goto(web);
    await tab('Assistant').click();
    await field('Message JARVIS').fill('Remind me to renew my driving license next month.');
    await button('Send message').click();
    await visible('New Lapse reminder');
    await field('Which day?').fill('2032-06-03');
    await button('Personal reminders').click();
    assert.equal(count, 0);
    await snap('reminder');
    await button('Review in JARVIS').click();
    await button('Confirm in Lapse').waitFor();
    assert.equal(count, 0);
    await visible('Personal reminders');
    await snap('review');
    await button('Confirm in Lapse').click();
    await visible('Change verified in Lapse');
    assert.equal(count, 1);
    await snap('verified');
    await page.goto(web);
    await tab('Settings').click();
    await button('Lapse').click();
    await button('Disconnect Lapse').click();
    await button('Disconnect').click();
    await button('Connect Lapse').waitFor();
  }
  return { issuer, journey };
}
module.exports = { fixture, settings };
