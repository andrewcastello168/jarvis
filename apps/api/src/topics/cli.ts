import knex from 'knex';
import { z } from 'zod';
import { BrainService } from '../ai/service.js';
import { loadRootEnv, readConfig } from '../config.js';
import { TopicCatalog, createTopic } from './catalog.js';
import { coverageKey, publicPhrase } from './types.js';
import { TopicWorker, reexpandTopic } from './worker.js';

async function main() {
  const [, , operation, arg, value] = process.argv;
  const actions = ['run', 'catalog-add', 'alias', 'review', 'approve', 'reexpand'];
  if (!actions.includes(operation) || (operation !== 'run' && !arg)) throw new Error('Invalid command.');
  loadRootEnv();
  const config = readConfig();
  const db = knex((await import('../../knexfile.cjs')).default);
  const stop = new AbortController();
  const interrupt = () => stop.abort();
  process.once('SIGINT', interrupt);
  process.once('SIGTERM', interrupt);
  try {
    const catalog = new TopicCatalog(db, config);
    if (operation === 'catalog-add') {
      const label = publicPhrase(arg);
      if (!label) throw new Error('Use an eligible public topic.');
      console.log(JSON.stringify({ id: await db.transaction(tx => createTopic(tx, label)) }));
      return;
    }
    const id = arg ? z.uuid().parse(arg) : undefined;
    if (operation === 'alias') { await catalog.addAlias(id!, value ?? ''); return; }
    if (operation === 'review') {
      console.log(JSON.stringify((await db('jarvis_topic_jobs').where({ key: coverageKey(id!) }).first('coverage', 'review')) ?? {}));
      return;
    }
    if (operation === 'reexpand') {
      console.log(JSON.stringify({ queued: await reexpandTopic(db, id!) }));
      return;
    }
    const brain = new BrainService(db, config, null);
    await brain.onModuleInit();
    const worker = new TopicWorker(db, config, null, brain, catalog);
    const result = operation === 'approve' ? await worker.approve(id!, value, stop.signal)
      : await worker.runOne(stop.signal, id ? coverageKey(id) : undefined);
    console.log(JSON.stringify(result));
  } finally {
    process.off('SIGINT', interrupt);
    process.off('SIGTERM', interrupt);
    await db.destroy();
  }
}
main().catch(() => {
  console.error('Usage: topics run [topic UUID] | catalog-add LABEL | alias UUID LABEL | review UUID | approve UUID URL | reexpand UUID');
  process.exitCode = 1;
});
