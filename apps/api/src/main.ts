import { argon2 } from 'node:crypto';
import knex from 'knex';
import { createApp } from './app.js';
export { default } from './app.js';
import { loadApiEnv, readConfig, readNewsConfig } from './config.js';

async function bootstrap() {
  if (typeof argon2 !== 'function') {
    throw new Error(`JARVIS API requires Node.js 24.7 or newer with crypto.argon2. Found ${process.version}. Run pnpm install, then pnpm dev:api.`);
  }
  loadApiEnv();
  const news = process.argv.includes('--news');
  const config = news ? readNewsConfig(process.env) : readConfig();
  const db = knex((await import('../knexfile.cjs')).default);
  try {
    await db.raw('select 1');
    if (news) {
      const active = await db('jarvis_sources').where({ status: 'active' }).first('id');
      if (!active) console.warn('No active feeds. Open Admin → Topics & Sources → Set up feeds.');
    }
    const app = await createApp(db, config);
    app.enableShutdownHooks();
    await app.listen(config.serverless ? Number(process.env.PORT) || config.port : config.port,
      config.serverless ? '0.0.0.0' : config.host);
    if (news) console.log('Local workers started. Check Admin → Background Jobs for successful runs. Keep this terminal open.');
  } catch (error) {
    await db.destroy();
    if ((error as NodeJS.ErrnoException)?.code === 'EADDRINUSE') {
      throw new Error(`Port ${config.port} is in use. Stop the existing API process before starting JARVIS again.`);
    }
    throw new Error('JARVIS could not start. Check the database and API configuration.');
  }
}

if (import.meta.main) bootstrap().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : 'JARVIS could not start.');
  process.exitCode = 1;
});
