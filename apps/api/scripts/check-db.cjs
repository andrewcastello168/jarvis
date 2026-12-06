const knex = require('knex');
const config = require('../knexfile.cjs');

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
  } finally {
    await db.destroy();
  }
}

checkDatabase().catch((error) => {
  console.error(`PostgreSQL check failed: ${error.message}`);
  process.exitCode = 1;
});
