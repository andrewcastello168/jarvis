import { argon2 } from 'node:crypto';
import knex from 'knex';
import { createApp } from './app';
import { loadApiEnv, readConfig } from './config';

async function bootstrap() {
  if (typeof argon2 !== 'function') {
    throw new Error(`JARVIS API requires Node.js 24.7 or newer with crypto.argon2. Found ${process.version}. Run pnpm install, then pnpm dev:api.`);
  }
  loadApiEnv();
  const config = readConfig();
  const db = knex(require('../knexfile.cjs'));
  try {
    await db.raw('select 1');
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
