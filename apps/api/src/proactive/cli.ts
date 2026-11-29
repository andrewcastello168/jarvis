import knex from 'knex';
import { BrainService } from '../ai/service';
import { ContextService } from '../assistant/context';
import { loadRootEnv, readConfig } from '../config';
import { PushDelivery } from './delivery';
import { ProactiveEngine } from './engine';
import { ProactiveScheduler } from './scheduler';

async function main() {
  const operation = process.argv[2];
  if (!['briefings', 'alerts', 'deliver', 'receipts', 'prune'].includes(operation)) throw new Error('Unknown operation');
  loadRootEnv();
  const config = readConfig();
  const db = knex(require('../../knexfile.cjs'));
  const stop = new AbortController();
  const abort = () => stop.abort();
  process.once('SIGINT', abort);
  process.once('SIGTERM', abort);
  try {
    const brain = new BrainService(db, config, null);
    if (operation === 'briefings') await brain.onModuleInit();
    const engine = new ProactiveEngine(db, config, brain, new ContextService(db, config));
    const delivery = new PushDelivery(db, config, null);
    const scheduler = new ProactiveScheduler(db, config, engine, delivery);
    if (operation === 'prune') { await scheduler.prune(); console.log('Pruned expired proactive records.'); }
    if (operation === 'deliver') console.log(JSON.stringify({ jobs: await delivery.process(stop.signal), mode: delivery.mode }));
    if (operation === 'receipts') console.log(JSON.stringify({ jobs: await delivery.receipts(stop.signal), mode: delivery.mode }));
    if (operation === 'briefings' || operation === 'alerts') console.log(JSON.stringify(await scheduler.run(operation, stop.signal)));
  } finally {
    process.off('SIGINT', abort);
    process.off('SIGTERM', abort);
    await db.destroy();
  }
}

main().catch(() => {
  console.error('Proactive command failed. Use briefings, alerts, deliver, receipts or prune with local configuration.');
  process.exitCode = 1;
});
