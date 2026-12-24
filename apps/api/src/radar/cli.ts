import knex from 'knex';
import { z } from 'zod';
import { BrainService } from '../ai/service.js';
import { ContextService } from '../assistant/context.js';
import { loadRootEnv, readConfig } from '../config.js';
import { RadarRanking } from './ranking.js';

async function main() {
  const [, , action, id, ...extra] = process.argv;
  if (action !== 'rank' || extra.length || id && !z.uuid().safeParse(id).success) {
    console.error('Usage: radar rank [user-uuid]');
    process.exitCode = 1;
    return;
  }
  loadRootEnv();
  const config = readConfig();
  const db = knex((await import('../../knexfile.cjs')).default);
  const stop = new AbortController();
  const interrupt = () => stop.abort();
  process.once('SIGINT', interrupt);
  process.once('SIGTERM', interrupt);
  try {
    const brain = new BrainService(db, config, null);
    await brain.onModuleInit();
    const ranking = new RadarRanking(db, config, brain, new ContextService(db, config));
    const result = await ranking.runOne(stop.signal, id);
    console.log(JSON.stringify(result));
    if (result.outcome === 'interrupted') process.exitCode = 1;
  } finally {
    process.off('SIGINT', interrupt);
    process.off('SIGTERM', interrupt);
    await db.destroy();
  }
}
main().catch(() => { console.error('Radar command failed. Check the local database and API configuration.'); process.exitCode = 1; });
