const knex = require('knex');
const config = require('../knexfile.cjs');

async function checkDatabase() {
  const db = knex(config);
  try {
    const { rows: [info] } = await db.raw(`
      select current_database() as database,
             current_user as username,
             current_setting('server_version') as version
    `);
    console.log(`PostgreSQL ${info.version} | ${info.database} | user ${info.username}`);
  } finally {
    await db.destroy();
  }
}

checkDatabase().catch((error) => {
  console.error(`Local PostgreSQL check failed: ${error.message}`);
  process.exitCode = 1;
});
