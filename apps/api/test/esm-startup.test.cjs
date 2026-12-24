const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const { randomBytes } = require('node:crypto');
const { resolve } = require('node:path');

test('hosted entry loads Nest and reaches Knex without synchronous require(esm)', () => {
  // Stop at URL validation before opening a database connection.
  const result = spawnSync(process.execPath, ['--no-experimental-require-module', 'dist/main.js'], {
    cwd: resolve(__dirname, '..'),
    env: {
      NODE_ENV: 'production',
      VERCEL: '1',
      JARVIS_JWT_SECRET: randomBytes(32).toString('hex'),
      JARVIS_DATABASE_URL: 'invalid',
    },
    encoding: 'utf8',
    timeout: 30000,
  });
  assert.equal(result.status, 1);
  assert.doesNotMatch(result.stderr, /ERR_REQUIRE_ESM|ERR_MODULE_NOT_FOUND/);
  assert.match(result.stderr, /Configure JARVIS_DATABASE_URL/);
});

test('Vercel app entry handles concurrent HTTP requests and recovers after failed initialization', () => {
  const script = `
    import assert from 'node:assert/strict';
    import { createServer } from 'node:http';
    import { once } from 'node:events';
    import local from './knexfile.cjs';

    // Load only the loopback Knex configuration before emulating the hosted runtime.
    assert.equal(local.connection.host, '127.0.0.1');
    assert.equal(local.connection.database, 'jarvis_dev');
    let connections = 0;
    local.pool = {
      min: 0, max: 3, idleTimeoutMillis: 500, reapIntervalMillis: 100,
      afterCreate(connection, done) { connections++; done(null, connection); },
    };
    process.env.VERCEL = '1';
    const { default: handler } = await import('./dist/app.js');
    assert.equal(typeof handler, 'function');
    assert.equal((await import('./dist/main.js')).default, handler);
    const secret = process.env.JARVIS_JWT_SECRET;
    delete process.env.JARVIS_JWT_SECRET;
    await assert.rejects(handler(), /initialization failed/);
    process.env.JARVIS_JWT_SECRET = secret;

    const server = createServer(handler).listen(0, '127.0.0.1');
    await once(server, 'listening');
    try {
      const url = 'http://127.0.0.1:' + server.address().port;
      await Promise.all(['/', '/health', '/health'].map(async path => {
        const result = await fetch(url + path);
        assert.equal(result.status, 200);
        assert.deepEqual(await result.json(), { status: 'ok' });
        assert.equal(result.headers.get('cache-control'), 'no-store');
      }));
      assert.equal(connections, 1);
      assert.equal((await fetch(url + '/admin/users')).status, 401);
      assert.equal((await fetch(url + '/favicon.ico')).status, 404);
    } finally {
      server.close();
    }
  `;
  const result = spawnSync(process.execPath, ['--no-experimental-require-module', '--input-type=module', '-e', script], {
    cwd: resolve(__dirname, '..'),
    env: {
      NODE_ENV: 'test',
      JARVIS_DATABASE_URL: '',
      ...(process.env.JARVIS_DB_PASSWORD && { JARVIS_DB_PASSWORD: process.env.JARVIS_DB_PASSWORD }),
      JARVIS_JWT_SECRET: randomBytes(32).toString('hex'),
    },
    encoding: 'utf8',
    timeout: 30000,
  });
  assert.equal(result.status, 0, result.stderr || result.error?.message);
});
