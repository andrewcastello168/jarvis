import { randomUUID } from 'node:crypto';
import type { Knex } from 'knex';
import type { DiscoveryConfig } from './config.js';
import { parseFeed } from './connectors.js';
import { abortable, safeEtag, safeModified } from './http.js';
import type { ValidatedSource } from './registry.js';
import { storeArticles } from './store.js';
import { DiscoveryError, type FeedResponse, type FeedTransport, type ParsedFeed, type PollLog, type Source } from './types.js';

type Claim = { source: Source; token: string; started: Date; hourly: boolean };
const hourMs = 60 * 60 * 1000;
type PollResult = { sourceId: string; outcome: Exclude<PollLog['outcome'], 'running' | 'lease_expired'> | 'stale'; metrics?: {
  fetched: number; inserted: number; duplicates: number; skipped: number;
}; error?: string };
const released = { lease_owner: null, lease_token: null, lease_expires_at: null };

async function databaseTime(tx: Knex.Transaction) {
  const answer = await tx.raw<{ rows: [{ now: Date }] }>('select clock_timestamp() as now');
  return answer.rows[0].now;
}

export function nextDelay(source: Source, error?: DiscoveryError, random = Math.random) {
  const interval = source.poll_interval_seconds * 1000;
  if (!error) return interval;
  if (error.code === 'CANCELLED') return 3000;
  const base = Math.min(86_400_000, Math.max(interval, 60000) * 2 ** Math.min(source.consecutive_failures, 10));
  return Math.max(Math.min(86_400_000, Math.round(base * (1 + random() * 0.2))), error.retryAfterMs ?? 0);
}

async function closeAttempt(tx: Knex.Transaction, token: string, now: Date, outcome: 'lease_expired' | 'cancelled') {
  const error = new DiscoveryError(outcome === 'lease_expired' ? 'LEASE_EXPIRED' : 'CANCELLED');
  await tx<PollLog>('jarvis_polling_logs').where({ attempt_id: token, outcome: 'running' }).update({
    outcome, error_code: error.code, error_message: error.message, completed_at: now,
    duration_ms: tx.raw('greatest(0, least(2147483647, extract(epoch from (?::timestamptz - started_at)) * 1000))::int', [now]),
  });
}

export class DiscoveryPoller {
  private readonly owner = randomUUID();

  constructor(private readonly db: Knex, private readonly config: DiscoveryConfig, private readonly transport: FeedTransport) {}

  async runCycle(signal: AbortSignal, sourceId?: string,
    { retainLogs = true, dueOnly = false, hourly = false } = {}): Promise<PollResult[]> {
    const results: PollResult[] = [];
    const cap = sourceId ? 1 : this.config.batchSize;
    while (results.length < cap && !signal.aborted) {
      const leases = await this.claim(Math.min(this.config.concurrency, cap - results.length), sourceId, dueOnly, hourly);
      if (!leases.length) break;
      results.push(...await Promise.all(leases.map(lease => this.poll(lease, signal))));
    }
    if (retainLogs && !signal.aborted) await this.retainLogs();
    return results;
  }

  private async claim(limit: number, sourceId: string | undefined, dueOnly: boolean, hourly: boolean) {
    return this.db.transaction(async tx => {
      await tx.raw('select pg_advisory_xact_lock(4849158, 41)');
      const now = await databaseTime(tx);
      const recent = new Date(+now - this.config.hostGapMs);
      const query = tx<Source>('jarvis_sources as s').select('s.*').where('s.status', 'active')
        .where(builder => builder.whereNull('s.lease_expires_at').orWhere('s.lease_expires_at', '<=', now))
        .whereNotExists(tx('jarvis_sources as h').select(1).whereRaw('h.endpoint_host = s.endpoint_host')
          .where(builder => builder.where('h.lease_expires_at', '>', now).orWhere('h.last_poll_at', '>', recent).orWhere('h.host_retry_until', '>', now)));
      if (await tx.schema.hasTable('jarvis_topic_jobs')) {
        query.whereNotExists(tx('jarvis_topic_jobs as j').select(1).whereRaw('j.outbound_host = s.endpoint_host').where('j.outbound_until', '>', now));
      }
      if (sourceId) query.where('s.id', sourceId);
      if (!sourceId || dueOnly) query.where('s.next_poll_at', '<=', now);
      const rows = await query.orderBy('s.next_poll_at').orderBy('s.id').limit(limit * 8).forUpdate('s').skipLocked();
      const leased: Claim[] = [];
      const hosts = new Set<string>();
      for (const source of rows) {
        if (leased.length === limit) break;
        if (hosts.has(source.endpoint_host)) continue;
        hosts.add(source.endpoint_host);
        const token = randomUUID();
        if (source.lease_token) await closeAttempt(tx, source.lease_token, now, 'lease_expired');
        await tx<Source>('jarvis_sources').where({ id: source.id }).update({
          lease_owner: this.owner, lease_token: token, lease_expires_at: new Date(+now + this.config.timeoutMs + 15000),
          last_poll_at: now, updated_at: now,
        });
        await tx<PollLog>('jarvis_polling_logs').insert({
          source_id: source.id, attempt_id: token, outcome: 'running', started_at: now,
        });
        leased.push({ source, token, started: now, hourly });
      }
      return leased;
    });
  }

  private async poll(claim: Claim, parent: AbortSignal): Promise<PollResult> {
    const { source } = claim;
    const deadline = AbortSignal.timeout(this.config.timeoutMs);
    const signal = AbortSignal.any([deadline, parent]);
    let response: FeedResponse | undefined;
    let feed: ParsedFeed | undefined;
    let failure: DiscoveryError | undefined;
    try {
      signal.throwIfAborted();
      response = await abortable(this.transport.fetch(source.endpoint_url, {
        etag: source.http_etag, lastModified: source.http_last_modified,
      }, signal), signal);
      if (response.status === 200) feed = parseFeed(response.body ?? '', response.url, source.allow_full_content, source.connector);
      signal.throwIfAborted();
    } catch (error) {
      failure = parent.aborted ? new DiscoveryError('CANCELLED', response?.status)
        : deadline.aborted ? new DiscoveryError('TIMEOUT', response?.status)
        : error instanceof DiscoveryError ? error : new DiscoveryError('CONNECT_FAILED');
    }
    try {
      return await this.finish(claim, failure, response, feed);
    } catch {
      try { return await this.finish(claim, new DiscoveryError('STORAGE', response?.status), response); }
      catch { return { sourceId: source.id, outcome: 'failed', error: 'STORAGE' }; }
    }
  }

  // The source was just inserted in this transaction. No worker can see it yet.
  // Commit validation, its first articles and the poll history together.
  async importNewSource(tx: Knex.Transaction, source: Source, validated: ValidatedSource, started: Date) {
    const token = randomUUID();
    await tx<PollLog>('jarvis_polling_logs').insert({
      source_id: source.id, attempt_id: token, outcome: 'running', started_at: started,
    });
    const claim = { source, token, started, hourly: false };
    return this.record(tx, claim, await databaseTime(tx), undefined, { status: 200, ...validated.validators }, validated.feed);
  }

  private async finish(claim: Claim, error?: DiscoveryError, response?: FeedResponse, feed?: ParsedFeed): Promise<PollResult> {
    return this.db.transaction(async tx => {
      const { source, token } = claim;
      const owned = await tx<Source>('jarvis_sources').where({
        id: source.id, status: 'active', lease_owner: this.owner, lease_token: token,
      }).forUpdate().first();
      const now = await databaseTime(tx);
      if (!owned?.lease_expires_at || +owned.lease_expires_at <= +now) return { sourceId: source.id, outcome: 'stale' };
      return this.record(tx, { ...claim, source: owned }, now, error, response, feed);
    });
  }

  private async record(tx: Knex.Transaction, claim: Claim, now: Date, error?: DiscoveryError,
    response?: Pick<FeedResponse, 'status' | 'etag' | 'lastModified'>, feed?: ParsedFeed): Promise<PollResult> {
    const { source: owned, token, started } = claim;
    const stored = error || !feed ? { inserted: 0, duplicates: 0, conflicts: 0 } : await storeArticles(tx, owned, feed.items, now);
    const completed = await databaseTime(tx);
    if (owned.lease_expires_at && +completed >= +owned.lease_expires_at) throw new DiscoveryError('LEASE_EXPIRED');
    const cancelled = error?.code === 'CANCELLED';
    const outcome = error ? cancelled ? 'cancelled' : 'failed' : response?.status === 304 ? 'not_modified' : 'success';
    const fetched = feed?.fetchedItems ?? 0;
    const skipped = error ? fetched : fetched - (feed?.items.length ?? 0) + stored.conflicts;
    const issue = error ?? (stored.conflicts ? new DiscoveryError('CONFLICTING_IDENTITY') : undefined);
    await tx<PollLog>('jarvis_polling_logs').where({ attempt_id: token, outcome: 'running' }).update({
      outcome, http_status: error?.httpStatus ?? response?.status ?? null,
      fetched_items: fetched, new_articles: stored.inserted, duplicates: stored.duplicates, skipped_items: skipped,
      duration_ms: Math.max(0, +completed - +started), completed_at: completed,
      error_code: issue?.code ?? null, error_message: issue?.message ?? null,
    });
    // An hourly Cron pass can start a few seconds later than its next scheduled invocation.
    const interval = nextDelay(owned, error);
    const next = claim.hourly && !error && interval === hourMs
      ? (Math.floor(+completed / hourMs) + 1) * hourMs : +completed + interval;
    await tx<Source>('jarvis_sources').where({ id: owned.id, lease_token: owned.lease_token }).update({
      ...released, last_poll_at: started, updated_at: completed, next_poll_at: new Date(next),
      consecutive_failures: error ? owned.consecutive_failures + (cancelled ? 0 : 1) : 0,
      host_retry_until: error?.retryAfterMs ? new Date(+completed + error.retryAfterMs) : null,
      ...(!error && { last_successful_poll_at: completed }),
      ...(!error && response?.status === 200 && { http_etag: safeEtag(response.etag), http_last_modified: safeModified(response.lastModified) }),
    });
    return { sourceId: owned.id, outcome, metrics: { fetched, inserted: stored.inserted, duplicates: stored.duplicates, skipped }, error: issue?.code };
  }

  private async retainLogs() {
    const expiry = new Date(Date.now() - this.config.logDays * 86_400_000);
    await this.db('jarvis_polling_logs').whereIn('id', this.db('jarvis_polling_logs')
      .select('id').where('completed_at', '<', expiry).orderBy('completed_at').limit(1000)).delete();
  }

  async changeStatus(sourceId: string, enabled: boolean, db: Knex = this.db) {
    return db.transaction(async tx => {
      const source = await tx<Source>('jarvis_sources').where({ id: sourceId }).forUpdate().first();
      if (!source) return false;
      if (source.status === (enabled ? 'active' : 'disabled')) return true;
      const now = await databaseTime(tx);
      if (source.lease_token) await closeAttempt(tx, source.lease_token, now, 'cancelled');
      await tx<Source>('jarvis_sources').where({ id: sourceId }).update({
        ...released, status: enabled ? 'active' : 'disabled', updated_at: now, ...(enabled && { next_poll_at: now }),
      });
      return true;
    });
  }
}
