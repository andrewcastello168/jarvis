import { randomUUID } from 'node:crypto';
import type { Knex } from 'knex';
import type { Config } from '../config.js';
import { consentSql, localCoverageSql, topicDemand } from './catalog.js';
import { endpointUrl } from '../discovery/urls.js';
import type { WebSearchProvider } from './search.js';
import type { Job } from './types.js';

export type Lease = Job & { token: string; actor: string; localOnly?: boolean };
export class Deferred extends Error {}
export class Fenced extends Error {}

export function eligibleTopicJobs(db: Knex, now: Date, review = false, minutes = 120) {
  return db<Job>('jarvis_topic_jobs as j').select<Job[]>('j.*').where('j.next_at', '<=', now)
    .where(builder => builder.whereIn('j.state', review ? ['review'] : ['pending', 'retry'])
      .modify(group => {
        if (!review) group.orWhere(q => q.where('j.kind', 'coverage').whereIn('j.state', ['complete', 'unavailable'])
          .whereNot('j.coverage', 'covered').where('j.updated_at', '<=', new Date(+now - minutes * 60_000)));
      })
      .orWhere(inner => inner.where('j.state', 'running').where('j.lease_until', '<=', now)))
    .whereExists(db('jarvis_watchlists as w').join('jarvis_preferences as p', 'p.user_id', 'w.user_id')
      .join('jarvis_users as u', 'u.id', 'w.user_id').where('u.status', 'active').where('w.enabled', true)
      .whereNotNull('w.discovery_key').whereRaw(review ? consentSql : `(${consentSql} or (j.kind='coverage' and ${localCoverageSql}))`).whereRaw(`(
        (j.kind = 'resolve' and w.topic_id is null and j.key = 'resolve:' || w.discovery_key
          and not exists (select 1 from jarvis_profiles pr where pr.user_id = w.user_id and to_jsonb(pr)->>'channel_model' = 'true'))
        or (j.kind = 'coverage' and j.topic_id = w.topic_id and not exists
          (select 1 from jarvis_topics t where t.id = j.topic_id and to_jsonb(t)->>'paused' = 'true'))
      )`).select(1));
}

export class TopicJobs {
  constructor(private readonly db: Knex, private readonly config: Config) {}

  async claim(key?: string, review = false): Promise<Lease | null> {
    return this.db.transaction(async tx => {
      const now = new Date();
      const schedule = this.config.management.available ? await tx('jarvis_job_schedules').where({ name: 'topics' }).first() : null;
      if (schedule && !schedule.enabled && !review) return null;
      const query = eligibleTopicJobs(tx, now, review, schedule?.minutes);
      if (key) query.where('j.key', key);
      // Give first attempts priority, but let aged retries catch up.
      const job = await query.orderByRaw(`case when j.state in ('complete', 'unavailable') then 2
        when j.state = 'pending' or j.next_at < ? then 0 else 1 end`, [new Date(+now - 30 * 60_000)])
        .orderBy('j.next_at').orderBy('j.key').forUpdate('j').skipLocked().first();
      if (!job) return null;
      const eligible = topicDemand(tx, job).select('w.user_id');
      const actor = (job.requested_by ? await eligible.clone().where('w.user_id', job.requested_by).first() : undefined)
        ?? await eligible.orderBy('w.created_at').orderBy('w.id').first();
      const local = !actor && !review && job.kind === 'coverage' ?
        await topicDemand(tx, job, true).first('w.user_id') : undefined;
      if (!actor && !local) return null;
      const token = randomUUID();
      // A new scheduled cycle may refresh a completed search. Preserve unfinished
      // reservations and every checkpoint on retries, pauses and lease recovery.
      const periodic = job.state === 'complete' || job.state === 'unavailable';
      if (periodic) {
        job.checkpoints = Object.fromEntries(Object.entries(job.checkpoints).filter(([step, checkpoint]) =>
          checkpoint.result === undefined || !(step.startsWith('search:') || step.startsWith('feed:'))));
      }
      const recovered = job.state === 'running' ? [{ state: 'lease_expired', at: now.toISOString() }] : [];
      await tx('jarvis_topic_jobs').where({ key: job.key }).update({
        state: 'running', lease_token: token, lease_until: new Date(+now + 180_000), updated_at: now,
        ...(periodic && { checkpoints: JSON.stringify(job.checkpoints) }),
        history: JSON.stringify([...job.history, ...recovered, ...(periodic ? [{ state: 'scheduled', at: now.toISOString() }] : [])].slice(-12)),
      });
      return { ...job, token, actor: (actor ?? local)!.user_id, localOnly: !!local };
    });
  }

  private owned(db: Knex, lease: Lease) {
    return db<Job>('jarvis_topic_jobs').where({ key: lease.key, lease_token: lease.token, revision: lease.revision })
      .where('lease_until', '>', new Date());
  }

  async authorized(lease: Lease) {
    return !!await this.owned(this.db, lease).first('key') &&
      !!await topicDemand(this.db, lease).where('w.user_id', lease.actor).first('w.id');
  }

  async fenced<T>(lease: Lease, task: (tx: Knex.Transaction, job: Job) => Promise<T>) {
    return this.db.transaction(async tx => {
      const job = await this.owned(tx, lease).forUpdate().first();
      if (!job || !await topicDemand(tx, lease, lease.localOnly).where('w.user_id', lease.actor).forShare('p').first('w.id')) throw new Fenced();
      return task(tx, job);
    });
  }

  async reserve(lease: Lease, step: string, provider?: WebSearchProvider['kind']) {
    if (lease.localOnly) throw new Fenced();
    return this.fenced(lease, async (tx, job) => {
      const prior = job.checkpoints[step];
      if (prior) return { id: prior.id, result: prior.result, replay: true };
      if (Object.keys(job.checkpoints).length >= 48) throw new Error('CHECKPOINT_LIMIT');
      const id = randomUUID();
      if (provider) {
        await tx.raw('select pg_advisory_xact_lock(4849158, 72)');
        const day = new Date(new Date().toISOString().slice(0, 10));
        const window = tx('jarvis_web_search_usage').where('created_at', '>=', day);
        const [total, personal] = await Promise.all([
          window.clone().count('* as count').first(),
          window.clone().where({ user_id: lease.actor }).count('* as count').first(),
        ]);
        if (Number(total?.count) >= this.config.topics.daily || Number(personal?.count) >= this.config.topics.accountDaily) throw new Deferred('SEARCH_QUOTA');
        await tx('jarvis_web_search_usage').insert({ request_id: id, provider, user_id: lease.actor, topic_id: lease.topic_id });
      }
      await tx('jarvis_topic_jobs').where({ key: lease.key }).update({ checkpoints: JSON.stringify({ ...job.checkpoints, [step]: { id } }) });
      return { id, result: undefined, replay: false };
    });
  }

  async checkpoint(lease: Lease, step: string, result: unknown, clear = false) {
    await this.fenced(lease, async (tx, job) => {
      const old = job.checkpoints[step];
      if (!old) throw new Fenced();
      const checkpoints = { ...job.checkpoints };
      if (clear) delete checkpoints[step];
      else checkpoints[step] = { ...old, result };
      await tx('jarvis_topic_jobs').where({ key: lease.key }).update({ checkpoints: JSON.stringify(checkpoints) });
    });
  }

  async acquireHost(lease: Lease, endpoint: string) {
    const host = endpointUrl(endpoint).hostname;
    await this.fenced(lease, async tx => {
      await tx.raw('select pg_advisory_xact_lock(4849158, 41)');
      const now = new Date();
      const recent = new Date(+now - this.config.discovery.hostGapMs);
      const inUse = await tx('jarvis_topic_jobs').where({ outbound_host: host }).whereNot({ key: lease.key }).where('outbound_until', '>', now).first('key');
      const polling = await tx('jarvis_sources').where({ endpoint_host: host }).where(builder =>
        builder.where('last_poll_at', '>', recent).orWhere('lease_expires_at', '>', now).orWhere('host_retry_until', '>', now)).first('id');
      if (inUse || polling) throw new Deferred('HOST_BUSY');
      await tx('jarvis_topic_jobs').where({ key: lease.key }).update({
        outbound_host: host, outbound_until: new Date(+now + this.config.discovery.timeoutMs + this.config.discovery.hostGapMs),
      });
    });
  }

  async releaseHost(lease: Lease, endpoint: string) {
    await this.owned(this.db, lease).where({ outbound_host: endpointUrl(endpoint).hostname })
      .update({ outbound_host: null, outbound_until: null });
  }

  async housekeep() {
    const now = new Date();
    await this.db('jarvis_web_search_usage').where({ status: 'reserved' }).where('created_at', '<', new Date(+now - 240_000))
      .update({ status: 'unknown', finished_at: now });
    const old = this.db('jarvis_web_search_usage').select('request_id').where('created_at', '<', new Date(+now - 30 * 86_400_000)).limit(500);
    await this.db('jarvis_web_search_usage').whereIn('request_id', old).delete();
  }

  async pause(lease: Lease) {
    return this.owned(this.db, lease).update({ state: 'pending', lease_token: null, lease_until: null,
      next_at: new Date(), updated_at: new Date() });
  }

  async finish(lease: Lease, state: string, changes: Partial<Job> = {}) {
    return this.db.transaction(async tx => {
      const job = await this.owned(tx, lease).forUpdate().first();
      if (!job) return false;
      const now = new Date();
      if (!await topicDemand(tx, lease, lease.localOnly).where('w.user_id', lease.actor).first('w.id') && state !== 'complete') {
        state = 'retry';
        changes = {};
      }
      const failures = state === 'retry' || state === 'failed' ? job.failures + 1 : 0;
      const next = state === 'retry' ? new Date(+now + 60_000 * 2 ** Math.min(failures, 6)) : now;
      await tx('jarvis_topic_jobs').where({ key: lease.key }).update({
        ...changes, ...(changes.review ? { review: JSON.stringify(changes.review) } : {}),
        state, failures, next_at: next, lease_token: null, lease_until: null, updated_at: now,
        history: JSON.stringify([...job.history, { state, at: now.toISOString() }].slice(-12)),
      });
      return true;
    });
  }
}
