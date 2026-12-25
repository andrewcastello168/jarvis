const test = require('node:test');
const assert = require('node:assert/strict');
const middleware = require('../../apps/admin/middleware.js').default;
const origin = 'https://console.example.test';
const api = 'https://backend.example.test';

function send(path, headers = {}, method = 'POST') {
  return middleware(new Request(origin + path, { method, headers }));
}

test('only same-origin auth requests can reach the fixed HTTPS API', () => {
  process.env.JARVIS_ADMIN_API_ORIGIN = api;
  for (const path of ['/auth/login', '/auth/refresh', '/auth/logout']) {
    assert.equal(send(path).status, 403);
    assert.equal(send(path, { origin: api }).status, 403);
    const result = send(path, { origin, cookie: 'other=private; jarvis_refresh=session' });
    assert.equal(result.headers.get('x-middleware-rewrite'), api + path);
    assert.equal(result.headers.get('x-middleware-request-cookie'), 'jarvis_refresh=session');
    assert.equal(result.headers.get('x-middleware-request-origin'), origin);
  }
  for (const path of ['/auth/register', '/admin/../internal/jobs', '/plugins/lapse/callback']) {
    assert.equal(send(path, { origin }).status, 404);
  }
});

test('admin routes preserve query and authorization without forwarding unrelated credentials', () => {
  process.env.JARVIS_ADMIN_API_ORIGIN = api;
  const path = '/admin/users?q=a%2Bb&offset=2';
  const result = send(path, { authorization: 'Bearer test', cookie: 'private=value' }, 'GET');
  assert.equal(result.headers.get('x-middleware-rewrite'), api + path);
  assert.equal(result.headers.get('x-middleware-request-authorization'), 'Bearer test');
  assert.equal(result.headers.has('x-middleware-request-cookie'), false);
});

test('invalid upstream and self-rewrites fail closed', () => {
  for (const value of ['', 'invalid', 'http://example.test', api + '/path', origin]) {
    process.env.JARVIS_ADMIN_API_ORIGIN = value;
    assert.equal(send('/health', {}, 'GET').status, 503);
  }
});
