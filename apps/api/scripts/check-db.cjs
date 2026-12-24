const { existsSync } = require('node:fs');
const { resolve } = require('node:path');
const knex = require('knex');
const { monitorStorage } = require('../src/proactive/monitor-storage.cjs');

const migration = '202612250019_intelligence.cjs';

async function inspectDatabase(db) {
  const { rows: [info] } = await db.raw(`
    select current_database() as database,
           current_user as username,
           current_schema() as schema,
           current_setting('server_version') as version,
           (select ssl from pg_stat_ssl where pid = pg_backend_pid()) as postgres_tls,
           to_regclass('jarvis_automations') is not null as has_tasks,
           to_regclass('jarvis_automation_runs') is not null as has_runs,
           has_table_privilege(to_regclass('jarvis_knex_migrations'), 'SELECT') as can_read_history
  `);
  const state = await monitorStorage(db);
  const missing = [];
  if (!info.has_tasks) missing.push('jarvis_automations');
  if (!info.has_runs) missing.push('jarvis_automation_runs');
  const readiness = {
    ready: 'both tables accessible to this role',
    migration: 'missing ' + missing.join(', '),
    permissions: 'missing table permissions. Review the grants after migration 19',
  };
  const lines = [`PostgreSQL ${info.version} | ${info.database} | role ${info.username} | schema ${info.schema}`];
  if (db.client.config.connection.ssl) {
    lines.push(`Client TLS verified | PostgreSQL backend TLS ${info.postgres_tls === true ? 'on' : 'off'}`);
  }
  lines.push('Automations | ' + readiness[state]);
  // The runtime role intentionally has no access to Knex history. Never create metadata during a check.
  if (info.can_read_history) {
    const applied = await db('jarvis_knex_migrations').where({ name: migration }).first('name');
    lines.push('Migration 19 | ' + (applied ? 'recorded' : 'not recorded'));
    if (Boolean(applied) !== (missing.length === 0) || missing.length === 1) {
      lines.push('Schema and history differ. Inspect both before running migrations.');
    }
  } else if (missing.length) {
    lines.push('Migration 19 | history unavailable to this role. Check with the migration role or SQL Editor.');
  }
  return lines;
}

async function checkDatabase() {
  // Match API startup precedence without changing the connection used by Knex migration commands.
  const apiEnv = resolve(__dirname, '../.env');
  if (existsSync(apiEnv)) process.loadEnvFile(apiEnv);
  const db = knex(require('../knexfile.cjs'));
  try {
    const lines = await db.transaction(inspectDatabase, { readOnly: true });
    for (const line of lines) console.log(line);
  } finally {
    await db.destroy();
  }
}

if (require.main === module) {
  checkDatabase().catch((error) => {
    console.error(`PostgreSQL check failed: ${error.message}`);
    process.exitCode = 1;
  });
}

module.exports = { inspectDatabase };
