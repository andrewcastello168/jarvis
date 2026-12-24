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
