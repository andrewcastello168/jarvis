import { readFileSync } from 'node:fs';
import knex from 'knex';
import { z } from 'zod';
import { loadRootEnv } from '../config.js';
import { readDiscoveryConfig } from './config.js';
import { SecureFeedHttp } from './http.js';
import { DiscoveryPoller } from './poller.js';
import { intervalSeconds, publicSource, registerSource, sourceSpec } from './registry.js';
import { DiscoveryError, type PollLog, type Source } from './types.js';

const usage = 'Usage: discovery register <json-file> | list | enable <uuid> | disable <uuid> | interval <uuid> <seconds> | poll [uuid] | health <uuid> | logs <uuid>';

function show(source: Source) {
  return { ...publicSource(source), connector: source.connector, host: source.endpoint_host,
    intervalSeconds: source.poll_interval_seconds, nextPollAt: source.next_poll_at,
    lastPollAt: source.last_poll_at, hostRetryUntil: source.host_retry_until, failures: source.consecutive_failures, status: source.status };
}
const print = (value: unknown) => console.log(JSON.stringify(value, null, 2));

async function main() {
  const [, , command, arg, value, ...extra] = process.argv;
  if (extra.length || !Object.hasOwn({ register: 1, list: 1, enable: 1, disable: 1, interval: 1, poll: 1, health: 1, logs: 1 }, command ?? '')) {
    throw new Error(usage);
  }
  if ((command === 'list' && arg) || (command !== 'list' && command !== 'poll' && !arg) ||
    (command === 'interval' ? !value : !!value)) throw new Error(usage);
  loadRootEnv();
  const settings = readDiscoveryConfig(process.env);
  const db = knex((await import('../../knexfile.cjs')).default);
  const transport = new SecureFeedHttp(settings.maxBytes);
  const poller = new DiscoveryPoller(db, settings, transport);
  const stop = new AbortController();
  const interrupt = () => stop.abort();
  process.once('SIGINT', interrupt);
  process.once('SIGTERM', interrupt);
  try {
    if (command === 'register') {
      // A registration file is deliberately explicit and contains one source or a short list.
      const raw = readFileSync(arg!, 'utf8');
      const parsed: unknown = JSON.parse(raw);
      const specs = z.array(sourceSpec).min(1).max(20).parse(Array.isArray(parsed) ? parsed : [parsed]);
      let rejected = false;
      for (const [index, spec] of specs.entries()) {
        if (stop.signal.aborted) break;
        try { print(show(await registerSource(db, settings, transport, spec, stop.signal))); }
        catch (error) {
          rejected = true;
          console.error(`Registration ${index + 1}: ${error instanceof DiscoveryError ? error.message : 'could not register this source.'}`);
        }
      }
      if (rejected) process.exitCode = 1;
      return;
    }
    if (command === 'list') {
      print((await db<Source>('jarvis_sources').orderBy('name').orderBy('id')).map(show));
      return;
    }
    const id = arg ? z.uuid().parse(arg) : undefined;
    const source = id ? await db<Source>('jarvis_sources').where({ id }).first() : undefined;
    if (id && !source) throw new Error('Unknown source ID.');
    if (command === 'poll') {
      const results = await poller.runCycle(stop.signal, id);
      print(results);
      if (results.some(result => result.outcome === 'failed' || result.outcome === 'stale')) process.exitCode = 1;
      return;
    }
    if (command === 'enable' || command === 'disable') {
      print({ updated: await poller.changeStatus(id!, command === 'enable') });
      return;
    }
    if (command === 'interval') {
      const seconds = intervalSeconds.parse(Number(value));
      const [updated] = await db<Source>('jarvis_sources').where({ id }).update(
        { poll_interval_seconds: seconds, next_poll_at: new Date(Date.now() + seconds * 1000), updated_at: new Date() },
      ).returning('*');
      print(show(updated));
      return;
    }
    if (command === 'health') print(show(source!));
    if (command === 'logs') print(await db<PollLog>('jarvis_polling_logs').where({ source_id: id })
      .where('started_at', '>=', new Date(Date.now() - settings.logDays * 86_400_000)).orderBy('started_at', 'desc').limit(30));
  } finally {
    process.off('SIGINT', interrupt);
    process.off('SIGTERM', interrupt);
    await db.destroy();
  }
}

main().catch((error: unknown) => {
  // Avoid printing database connection details, feed URLs, or untrusted values from validation.
  const message = error instanceof Error && [usage, 'Unknown source ID.'].includes(error.message) ? error.message
    : error instanceof DiscoveryError ? error.message : 'Discovery command failed. Check the local database, arguments, and configuration.';
  console.error(message);
  process.exitCode = 1;
});
