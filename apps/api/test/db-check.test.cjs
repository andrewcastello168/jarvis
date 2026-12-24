const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } = require('node:fs');
const { join, resolve } = require('node:path');
const { tmpdir } = require('node:os');

test('db:check runs before a build without TS stripping and uses the API environment before the root file', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'jarvis-check-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const api = join(root, 'apps/api');
  mkdirSync(join(api, 'scripts'), { recursive: true });
  mkdirSync(join(api, 'src/proactive'), { recursive: true });
  for (const file of ['scripts/check-db.cjs', 'src/proactive/monitor-storage.cjs', 'knexfile.cjs']) {
    cpSync(resolve(__dirname, '..', file), join(api, file));
  }
  // Invalid URL keeps this smoke test offline. Only the API file selects hosted configuration.
  writeFileSync(join(root, '.env'), 'JARVIS_DATABASE_URL=\n');
  writeFileSync(join(api, '.env'), 'JARVIS_DATABASE_URL=invalid-private-sentinel\n');
  const env = { ...process.env, NODE_PATH: resolve(__dirname, '../node_modules') };
  for (const key of ['JARVIS_DATABASE_URL', 'JARVIS_DB_PASSWORD', 'NODE_OPTIONS', 'NODE_ENV', 'VERCEL']) delete env[key];
  const check = () => spawnSync(process.execPath, ['--no-experimental-strip-types', join(api, 'scripts/check-db.cjs')],
    { cwd: root, env, encoding: 'utf8' });
  const result = check();
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Configure JARVIS_DATABASE_URL/);
  assert.doesNotMatch(result.stderr, /invalid-private-sentinel|SyntaxError/);
  env.JARVIS_DATABASE_URL = '';
  assert.match(check().stderr, /Set JARVIS_DB_PASSWORD/);
});
