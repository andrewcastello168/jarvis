import { randomUUID } from 'node:crypto';
import type { Knex } from 'knex';
import { z } from 'zod';
import type { Config } from '../config';
import { refreshManagement } from '../admin/runtime';
import { eligibleTopicJobs } from '../topics/jobs';
import { audit, conflict, denied } from '../admin/security';

export const operations = z.enum(['topics', 'discovery', 'radar', 'proactive', 'notifications', 'cleanup']);
export type Operation = z.infer<typeof operations>;

// One operation lease across timer, HTTP and manual execution. The existing per-item
// leases still fence individual writes if the top-level process is interrupted.
export async function scheduled<T>(db: Knex, config: Config, name: Operation, run: () => Promise<T>, actor?: string) {
  if (!config.management.available) return run();
  await refreshManagement(db, config);
  const id = randomUUID();
  const acquired = await db.transaction(async (tx) => {
    if (
      actor &&
      !(await tx('jarvis_users')
        .where({ id: actor, status: 'active' })
        .whereIn('role', ['admin', 'owner'])
        .forShare()
        .first('id'))
    )
      throw denied();
    const job = await tx('jarvis_job_schedules').where({ name }).forUpdate().first();
    const now = Date.now();
    if (!job?.enabled || +job.lease_until > now) {
      if (actor) throw conflict('This schedule is paused or running.');
      return false;
    }
    if (!actor && +job.next_at > now) {
      if (name !== 'topics' || !(await eligibleTopicJobs(tx, new Date(now), false, job.minutes).first())) return false;
    }
    if (job.lease)
      await tx('jarvis_job_runs')
        .where({ id: job.lease, status: 'running' })
        .update({ status: 'interrupted', finished_at: new Date() });
    // Round to the start of the minute so a late tick cannot skip the next minute.
    await tx('jarvis_job_schedules')
      .where({ name })
      .update({
        lease: id,
        lease_until: new Date(now + 90_000),
        ...(!actor && { next_at: new Date((Math.floor(now / 60000) + job.minutes) * 60000) }),
      });
    await tx('jarvis_job_runs').insert({ id, name, actor_id: actor, status: 'running' });
    if (actor) await audit(tx, actor, 'job.requested', name, { run: id });
    return true;
  });
  if (!acquired) return;
  let status = 'failed';
  const details: Record<string, number> = {};
  try {
    const result = await run();
    // Only record counters. Worker results can include private identifiers.
    const counters = Array.isArray(result) ? { outcomes: result } : (result ?? {});
    for (const [key, value] of Object.entries(counters)) {
      if (Array.isArray(value)) {
        details[key] = value.length;
        for (const item of value) {
          const outcome = typeof item === 'object' && item ? item.outcome : item;
          if (typeof outcome === 'string' && /^[a-z_]{1,32}$/.test(outcome))
            details[outcome] = (details[outcome] ?? 0) + 1;
        }
      }
    }
    status = details.failed || details.retry || details.interrupted || details.error ? 'partial' : 'completed';
    return result;
  } finally {
    await db.transaction(async (tx) => {
      const released = await tx('jarvis_job_schedules')
        .where({ name, lease: id })
        .update({
          lease: null,
          lease_until: null,
          ...(status === 'failed' && { next_at: new Date(Date.now() + 30000) }),
        });
      if (released) await tx('jarvis_job_runs').where({ id }).update({ status, details, finished_at: new Date() });
    });
  }
}

export async function cleanup(db: Knex) {
  const result = await db.raw('select jarvis_cleanup(false, 1000) as report');
  await db('jarvis_job_runs')
    .where('started_at', '<', new Date(Date.now() - 30 * 86400000))
    .delete();
  return { report: result.rows[0].report };
}
