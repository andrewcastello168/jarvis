import knex from 'knex';
import { createApp } from './app';
import { loadRootEnv, readConfig } from './config';

async function bootstrap() {
  loadRootEnv();
  const config = readConfig();
  const db = knex(require('../knexfile.cjs'));
  try {
    const result = await db.raw<{ rows: [{ schema: string }] }>('select current_schema() as schema');
    if (db.client.config.migrations.schemaName === 'jarvis' && result.rows[0]?.schema !== 'jarvis') {
      throw new Error('The hosted role must default to the jarvis schema.');
    }
    const app = await createApp(db, config);
    app.enableShutdownHooks();
    await app.listen(config.serverless ? Number(process.env.PORT) || config.port : config.port,
      config.serverless ? '0.0.0.0' : config.host);
  } catch {
    await db.destroy();
    throw new Error('JARVIS could not start. Check the database and API configuration.');
  }
}

bootstrap().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : 'JARVIS could not start.');
  process.exitCode = 1;
});
