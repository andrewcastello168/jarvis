// Exercise the deployed middleware contract but forward only to the local test API.
const { createServer, request } = require('node:http');
const assert = require('node:assert/strict');
const middleware = require('../../apps/admin/middleware.js').default;

module.exports = function proxyServer(staticServer, consoleOrigin, localApi) {
  const upstream = 'https://backend.example.test';
  process.env.JARVIS_ADMIN_API_ORIGIN = upstream;
  return createServer((req, res) => {
    if (!/^\/(auth\/|admin\/|health$)/.test(req.url)) return staticServer.emit('request', req, res);
    const result = middleware(new Request(consoleOrigin + req.url, { method: req.method, headers: req.headers }));
    if (!result.ok) return res.writeHead(result.status).end();
    const target = new URL(result.headers.get('x-middleware-rewrite'));
    assert.equal(target.origin, upstream);
    assert.equal(target.pathname + target.search, req.url);
    const headers = {};
    for (const key of result.headers.get('x-middleware-override-headers').split(',').filter(Boolean)) {
      headers[key] = result.headers.get('x-middleware-request-' + key);
    }
    const call = request(localApi + req.url, { method: req.method, headers }, response => {
      res.writeHead(response.statusCode, response.headers);
      response.pipe(res);
    });
    call.on('error', () => res.writeHead(502).end());
    req.pipe(call);
  });
};
