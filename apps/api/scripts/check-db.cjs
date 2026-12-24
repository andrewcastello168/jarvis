const knex = require('knex');
const config = require('../knexfile.cjs');
// The workspace pins Node 24. This helper with type-only imports also works before the first Nest build.
const { monitorStorage } = require('../src/proactive/monitor-storage.ts');

async function checkDatabase() {
  const db = knex(config);
  try {
    const { rows: [info] } = await db.raw(`
      select current_database() as database,
             current_user as username,
             current_schema() as schema,
             current_setting('server_version') as version,
             (select ssl from pg_stat_ssl where pid = pg_backend_pid()) as postgres_tls
    `);
    console.log(`PostgreSQL ${info.version} | ${info.database} | role ${info.username} | schema ${info.schema}`);
    if (config.connection.ssl) console.log(`Client TLS verified | PostgreSQL backend TLS ${info.postgres_tls === true ? 'on' : 'off'}`);
    const monitors = await monitorStorage(db);
    const readiness = {
      ready: 'both tables accessible to this role',
      migration: 'missing tables. Check migration 19 in the selected schema',
      permissions: 'missing table permissions. Review the grants after migration 19',
    };
    console.log('Automations | ' + readiness[monitors]);
  } finally {
    await db.destroy();
  }
}

checkDatabase().catch((error) => {
  console.error(`PostgreSQL check failed: ${error.message}`);
  process.exitCode = 1;
});
