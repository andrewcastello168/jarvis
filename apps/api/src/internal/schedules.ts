import { randomUUID } from 'node:crypto';
import type { Knex } from 'knex';
import { z } from 'zod';
import type { Config } from '../config.js';
import { monitorStorage } from '../proactive/monitor-storage.cjs';
import { refreshManagement } from '../admin/runtime.js';
import { eligibleTopicJobs } from '../topics/jobs.js';
import { audit, conflict, denied } from '../admin/security.js';

export const operations = z.enum(['topics', 'discovery', 'radar', 'proactive', 'notifications', 'cleanup']);
export type Operation = z.infer<typeof operations>;

export async function backlog(db: Knex, operation: Operation, pushMode: string) {
  async function count(query: Knex.QueryBuilder) {
    const row = await db
      .from(query.clearSelect().select(db.raw('1')).limit(1001).as('due'))
      .count('* as count')
      .first();
    return Number(row?.count);
  }

  const now = new Date();
  switch (operation) {
    case 'cleanup':
      return { due: 0 };
    case 'topics':
      return { due: await count(eligibleTopicJobs(db, now)) };
    case 'discovery':
      return { due: await count(db('jarvis_sources').where({ status: 'active' }).where('next_poll_at', '<=', now)) };
    case 'radar':
      return {
        due: await count(
          db('jarvis_radar_state as r')
            .join('jarvis_profiles as p', 'p.user_id', 'r.user_id')
            .join('jarvis_preferences as f', 'f.user_id', 'r.user_id')
            .join('jarvis_users as u', 'u.id', 'r.user_id')
            .where('u.status', 'active')
            .whereNotNull('p.onboarded_at')
            .whereRaw("f.privacy->'personalization' is distinct from 'false'::jsonb")
            .where('r.next_run_at', '<=', now),
        ),
      };
    case 'proactive':
      return {
        due: (await monitorStorage(db) === 'ready'
          ? await count(db('jarvis_automations').where({ enabled: true }).where('next_at', '<=', now))
          : 0) + await count(
          db('jarvis_proactive_state').where((q) =>
            q.where('next_briefing_at', '<=', now).orWhere('next_alert_at', '<=', now),
          ),
        ),
      };
    case 'notifications':
      return {
        due: await count(
          db('jarvis_notification_history')
            .where('provider', pushMode)
            .where((q) =>
              q
                .whereIn('state', ['queued', 'submitted'])
                .where('next_at', '<=', now)
                .orWhere((inner) => inner.where('state', 'sending').where('lease_until', '<=', now)),
            ),
        ),
      };
  }
}

// One operation lease across timer, HTTP and manual execution. The existing per-item
// leases still fence individual writes if the top-level process is interrupted.
export async function scheduled<T>(
  db: Knex,
  config: Config,
  name: Operation,
  run: (manual: boolean) => Promise<T>,
  actor?: string,
) {
  if (!config.management.available) return run(!!actor);
  await refreshManagement(db, config);
  const id = randomUUID();
  let request: string | undefined;
  let attempts = 0;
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
    // Consume the durable request on the next worker tick. It cannot advance
    // next_at or count as an automatic success, even when both are due.
    if (!actor && job.request_id && (!job.retry_at || +job.retry_at <= now)) {
      const allowed = await tx('jarvis_users')
        .where({ id: job.requested_by, status: 'active' })
        .whereIn('role', ['admin', 'owner'])
        .first('id');
      if (!allowed || job.attempts >= 3) {
        await tx('jarvis_job_schedules')
          .where({ name })
          .update({ request_id: null, requested_at: null, requested_by: null, retry_at: null, attempts: 0 });
        await audit(tx, job.requested_by, 'job.cancelled', name, { request: job.request_id });
      } else {
        actor = job.requested_by;
        request = job.request_id;
        attempts = job.attempts + 1;
      }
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
        ...(request && { attempts }),
        ...(!actor && {
          heartbeat_at: new Date(now),
          next_at: new Date((Math.floor(now / 60000) + job.minutes) * 60000),
        }),
      });
    await tx('jarvis_job_runs').insert({ id, name, actor_id: actor, request_id: request, status: 'running' });
    if (actor && !request) await audit(tx, actor, 'job.requested', name, { run: id });
    return true;
  });
  if (!acquired) return;
  let status = 'failed';
  const details: Record<string, number> = {};
  try {
    const result = await run(!!actor);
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
    // Compare residual work across completed automatic cycles, not the
    // usual increase in due work between ticks. Sampling cannot fail a run.
    if (!actor && name !== 'cleanup') {
      const sample = await backlog(db, name, config.proactive.pushMode).catch(() => null);
      if (sample) details.remaining = sample.due;
    }
    return result;
  } finally {
    await db.transaction(async (tx) => {
      const released = await tx('jarvis_job_schedules')
        .where({ name, lease: id })
        .update({
          lease: null,
          lease_until: null,
          ...(request
            ? status === 'failed' && attempts < 3
              ? { retry_at: new Date(Date.now() + 60000 * 2 ** (attempts - 1)) }
              : { request_id: null, requested_by: null, requested_at: null, retry_at: null, attempts: 0 }
            : !actor && status === 'failed' && { next_at: new Date(Date.now() + 30000) }),
        });
      if (released) await tx('jarvis_job_runs').where({ id }).update({ status, details, finished_at: new Date() });
    });
  }
}

export async function cleanup(db: Knex) {
  await db('jarvis_plugin_oauth').where('expires_at', '<=', new Date()).delete();
  const result = await db.raw('select jarvis_cleanup(false, 1000) as report');
  if (await monitorStorage(db) === 'ready') {
    await db('jarvis_automation_runs').where('updated_at', '<', new Date(Date.now() - 90 * 86400000)).delete();
  }
  await db('jarvis_job_runs')
    .where('started_at', '<', new Date(Date.now() - 30 * 86400000))
    .delete();
  return { report: result.rows[0].report };
}
