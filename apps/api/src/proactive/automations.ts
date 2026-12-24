import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Inject,
  Injectable,
  Param,
  Patch,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { Knex } from 'knex';
import { z } from 'zod';
import { AccessGuard } from '../auth.js';
import { CONFIG, DB, type Config } from '../config.js';
import { ApiError, type AuthenticatedRequest, validate } from '../http.js';
import type { PluginActivity } from '../plugins/service.js';
import { PluginService } from '../plugins/service.js';
import { subscriptionArticles } from '../topics/signals.js';
import { monitorStorage } from './monitor-storage.cjs';
import { clock } from './config.js';
import { addEvent } from './events.js';
import { daysAfter, localInstant, localTime } from './time.js';
import { day, settings } from './types.js';

const create = z
  .strictObject({
    kind: z.enum(['topic', 'lapse']),
    watchId: z.uuid().optional(),
    time: clock,
    weekday: z.number().int().min(0).max(6).nullable().default(null),
  })
  .refine((v) => (v.kind === 'topic') === !!v.watchId, 'Choose a followed topic.');
type Task = {
  id: string;
  user_id: string;
  kind: 'topic' | 'lapse';
  watch_id: string | null;
  local_time: string;
  weekday: number | null;
  enabled: boolean;
  lease_until: Date | null;
  next_at: Date;
  lease: string | null;
  created_at: Date;
};
const missing = () => new ApiError(404, 'NOT_FOUND', 'Monitor unavailable.');
const disabled = () =>
  new ApiError(
    409,
    'AUTOMATION_PERMISSION',
    'Enable personalization and check the connected app or followed topic first.',
  );

export function nextMonitor(time: string, weekday: number | null, zone: string, now: Date) {
  let date = localTime(now, zone).day;
  if (weekday !== null) date = daysAfter(date, (weekday - new Date(date).getUTCDay() + 7) % 7);
  const due = localInstant(date, time, zone);
  return due > now ? due : localInstant(daysAfter(date, weekday === null ? 1 : 7), time, zone);
}

export function monitorList(db: Knex, user: string) {
  return db('jarvis_automations as m')
    .leftJoin('jarvis_watchlists as w', function () {
      this.on('w.id', 'm.watch_id').andOn('w.user_id', 'm.user_id');
    })
    .where('m.user_id', user)
    .orderBy('m.next_at')
    .select('m.id', 'm.kind', 'm.enabled', 'm.weekday', 'w.topic', {
      time: 'm.local_time',
      nextAt: 'm.next_at',
      watchId: 'm.watch_id',
    });
}

@Injectable()
export class Automations {
  constructor(
    @Inject(DB) private readonly db: Knex,
    @Inject(CONFIG) private readonly config: Config,
    private readonly plugins: PluginService,
  ) {}

  private async requireStorage() {
    if (await monitorStorage(this.db) !== 'ready') {
      throw new ApiError(503, 'MONITORS_UNAVAILABLE', 'Automations need a server update. Contact the workspace owner.');
    }
  }

  async list(user: string) {
    const storage = await monitorStorage(this.db);
    if (storage !== 'ready') {
      return { available: false, reason: storage, items: [], runs: [], watches: [], enabled: false, canRead: false };
    }
    const items = await monitorList(this.db, user);
    const runs = !items.length ? [] : await this.db('jarvis_automation_runs')
      .whereIn(
        'automation_id',
        items.map((t) => t.id),
      )
      .select('status', 'attempts', { task: 'automation_id', at: 'updated_at' })
      .orderBy('updated_at', 'desc')
      .limit(30);
    const watches = await this.db('jarvis_watchlists')
      .where({ user_id: user, enabled: true })
      .whereNotNull('topic_id')
      .select('id', 'topic');
    const job = await this.db('jarvis_job_schedules')
      .where({ name: 'proactive' })
      .first('heartbeat_at', 'enabled');
    const canRead = this.plugins.live && (await this.plugins.canRead(user));
    const monitor = items.find((t) => t.kind === 'lapse' && t.enabled);
    let upcoming: PluginActivity['result'];
    if (monitor && canRead) {
      const current = await settings(this.db, user);
      if (current?.personalized) {
        const run = await this.db('jarvis_automation_runs')
          .where({ automation_id: monitor.id, local_day: localTime(new Date(), current.zone).day })
          .whereNotNull('execution_id')
          .first('execution_id');
        if (run) {
          const activity = await this.plugins.status(user, run.execution_id);
          if (activity.result) upcoming = { ...activity.result, items: activity.result.items.slice(0, 3) };
        }
      }
    }
    return { available: true, items, runs, watches, canRead, upcoming, heartbeat: job?.heartbeat_at, enabled: job?.enabled };
  }

  async add(user: string, input: z.infer<typeof create>, now = new Date()) {
    await this.requireStorage();
    return this.db.transaction(async (tx) => {
      await tx('jarvis_users').where({ id: user }).forUpdate().first();
      const profile = await settings(tx, user, true);
      if (
        !profile?.personalized ||
        (input.watchId
          ? !(await tx('jarvis_watchlists')
              .where({ user_id: user, id: input.watchId, enabled: true })
              .whereNotNull('topic_id')
              .first())
          : !this.plugins.live || !(await this.plugins.canRead(user, now, tx)))
      )
        throw disabled();
      const [item] = await tx('jarvis_automations')
        .insert({
          user_id: user,
          kind: input.kind,
          watch_id: input.watchId ?? null,
          local_time: input.time,
          weekday: input.weekday,
          next_at: nextMonitor(input.time, input.weekday, profile.zone, now),
          created_at: now,
        })
        .onConflict()
        .ignore()
        .returning('id');
      if (!item) throw new ApiError(409, 'MONITOR_EXISTS', 'Already monitoring this source.');
      return item;
    });
  }

  async change(user: string, id: string, enabled?: boolean) {
    await this.requireStorage();
    return this.db.transaction(async (tx) => {
      const current = await settings(tx, user, true);
      if (!current) throw missing();
      const query = tx<Task>('jarvis_automations').where({ user_id: user, id });
      const task = await query.clone().forUpdate().first();
      if (!task) throw missing();
      if (enabled === undefined) await query.delete();
      else {
        await query.update({
          enabled,
          lease: null,
          lease_until: null,
          next_at: nextMonitor(task.local_time, task.weekday, current.zone, new Date()),
        });
        await tx('jarvis_automation_runs')
          .where({ automation_id: id, status: 'running' })
          .update({ status: 'muted' });
      }
    });
  }

  private async claim(now: Date) {
    return this.db.transaction(async (tx) => {
      const task = await tx<Task>('jarvis_automations')
        .where({ enabled: true })
        .where('next_at', '<=', now)
        .where((q) => q.whereNull('lease_until').orWhere('lease_until', '<=', now))
        .orderBy('next_at')
        .forUpdate()
        .skipLocked()
        .first();
      if (!task) return null;
      const profile = await settings(tx, task.user_id);
      const zone = profile?.zone ?? 'UTC';
      const date = localTime(now, zone).day;
      const next_at = nextMonitor(task.local_time, task.weekday, zone, now);
      const update = tx('jarvis_automations').where({ id: task.id });
      const match = { automation_id: task.id, local_day: date };
      await tx('jarvis_automation_runs')
        .where({ automation_id: task.id, status: 'running' })
        .whereNot('local_day', date)
        .update({ status: 'failed', updated_at: now });
      const prior = await tx('jarvis_automation_runs').where(match).first();
      if (
        localInstant(date, task.local_time, zone) > now ||
        (task.weekday !== null && task.weekday !== new Date(date).getUTCDay()) ||
        (prior && prior.status !== 'running')
      ) {
        await update.update({ next_at, lease: null, lease_until: null });
        return { skip: true } as const;
      }
      if (prior?.attempts >= 3) {
        await tx('jarvis_automation_runs').where(match).update({ status: 'failed', updated_at: now });
        await update.update({ next_at, lease: null, lease_until: null });
        return { skip: true } as const;
      }
      const lease = randomUUID();
      await update.update({ lease, lease_until: new Date(+now + 60000) });
      const [run] = await tx('jarvis_automation_runs')
        .insert({ ...match, status: 'running', updated_at: now })
        .onConflict(['automation_id', 'local_day'])
        .merge({ attempts: tx.raw('jarvis_automation_runs.attempts+1'), updated_at: now })
        .returning('*');
      return { task, run, date, next_at, zone, lease, personalized: profile?.personalized };
    });
  }

  private async check(task: Task, date: string, now: Date, signal: AbortSignal) {
    if (task.kind === 'lapse') {
      if (!this.plugins.live || !(await this.plugins.canRead(task.user_id, now))) return 'permission';
      const read = await this.plugins.run(
        task.user_id,
        randomUUID(),
        { tool: 'lapse.items.upcoming', args: { from: date, to: daysAfter(date, 1), includeEvents: true } },
        { origin: 'manual' },
        signal,
        now,
      );
      if (!read.result) return read.state === 'denied' ? 'permission' : 'failed';
      return { outcome: read.result.items.length ? 'due' : 'quiet', execution: read.id };
    }
    const watch = await this.db('jarvis_watchlists')
      .where({ user_id: task.user_id, id: task.watch_id, enabled: true })
      .first();
    if (!watch) return 'permission';
    const articles = await subscriptionArticles(this.db, watch, true);
    const recent = articles.filter(
      (a) =>
        +new Date(a.published_at ?? a.fetched_at) >
        Math.max(+task.created_at, +now - day * (task.weekday === null ? 1 : 7)),
    );
    if (!recent.length) return 'quiet';
    const article = await this.db('jarvis_articles as a')
      .whereIn(
        'a.id',
        recent.map((a) => a.id),
      )
      .whereNotExists(
        this.db('jarvis_feedback as f')
          .where({ 'f.user_id': task.user_id })
          .whereRaw('f.article_id=a.id')
          .where((q) => q.whereNotNull('f.dismissed_at').orWhere('f.vote', -1)),
      )
      .whereNotExists(
        this.db('jarvis_notifications as n')
          .where({ 'n.user_id': task.user_id })
          .whereRaw("(a.id=n.article_id or a.id=any(n.related_articles) or a.id::text=n.evidence->>'articleId')"),
      )
      .orderByRaw('coalesce(a.published_at,a.fetched_at) desc')
      .first('a.id');
    return (article?.id as string) || 'quiet';
  }

  async runDue(signal: AbortSignal, now = new Date()) {
    if (signal.aborted || await monitorStorage(this.db) !== 'ready') return 0;
    let completed = 0;
    for (let n = 0; n < this.config.proactive.batch && !signal.aborted; n++) {
      const work = await this.claim(now);
      if (!work) break;
      if ('skip' in work) continue;
      const { task, run, lease, date, zone, next_at } = work;
      const user = task.user_id;
      const checked = work.personalized
        ? await this.check(task, date, now, signal).catch(() => 'failed')
        : 'permission';
      const result = typeof checked === 'string' ? checked : checked.outcome;
      await this.db.transaction(async (tx) => {
        await tx('jarvis_users').where({ id: user }).forUpdate().first();
        const current = await settings(tx, user, true);
        const owned = tx('jarvis_automations').where({ id: task.id, lease, enabled: true });
        if (!(await owned.clone().forUpdate().first())) return;
        let status = result;
        if (!current?.personalized || current.zone !== zone) status = 'permission';
        else if (!['permission', 'quiet', 'failed'].includes(result)) {
          const reminders = task.kind === 'lapse';
          const eligible = reminders
            ? current.prefs.reminders && (await this.plugins.canRead(user, now, tx))
            : current.prefs.radarAlerts &&
              (await tx('jarvis_watchlists').where({ id: task.watch_id, user_id: user, enabled: true }).first());
          const alerts = await tx('jarvis_notifications')
            .where({ user_id: user, local_date: date })
            .whereNot('kind', 'briefing')
            .count('* as n')
            .first();
          // A regular Radar alert may have won while this monitor was reading.
          const repeated = !reminders && await tx('jarvis_notifications')
            .where({user_id:user})
            .whereRaw("(article_id=? or ?::uuid=any(related_articles) or evidence->>'articleId'=?)", [result,result,result])
            .first('id');
          const notified =
            eligible && !repeated &&
            Number(alerts?.n) < current.prefs.maxDailyAlerts &&
            (await addEvent(
              tx,
              this.config,
              {
                user,
                kind: 'insight',
                eventKey: 'monitor:' + (reminders ? date : result),
                localDay: date,
                title: reminders ? 'Upcoming in Lapse' : 'A tracked topic has an update',
                body: reminders ? 'Review the next two days in JARVIS.' : 'Open JARVIS to read the update.',
                evidence: {
                  kind: 'monitor',
                  id: task.id,
                  source: task.kind,
                  ...(!reminders && { articleId: result }),
                },
                expiresAt: new Date(+now + day),
              },
              current.prefs.push,
              now,
            ));
          status = notified ? 'notified' : 'muted';
        }
        const retry =
          status === 'failed' &&
          run.attempts < 3 &&
          +next_at > +now + 300000 &&
          localTime(new Date(+now + 300000), zone).day === date;
        await tx('jarvis_automation_runs')
          .where({ id: run.id })
          .update({
            status: retry ? 'running' : status,
            updated_at: now,
            execution_id: typeof checked === 'string' || status === 'permission' ? null : checked.execution,
          });
        await owned.update({ next_at: retry ? new Date(+now + 300000) : next_at, lease: null, lease_until: null });
        completed++;
      });
    }
    return completed;
  }
}

@Controller('automations')
@UseGuards(AccessGuard)
export class AutomationController {
  constructor(private readonly tasks: Automations) {}
  @Get() list(@Req() req: AuthenticatedRequest) {
    return this.tasks.list(req.identity.userId);
  }
  @Post() add(@Req() req: AuthenticatedRequest, @Body() body: unknown) {
    return this.tasks.add(req.identity.userId, validate(create, body));
  }
  @Patch(':id')
  @HttpCode(204)
  change(@Req() req: AuthenticatedRequest, @Param('id') id: string, @Body() body: unknown) {
    return this.tasks.change(
      req.identity.userId,
      validate(z.uuid(), id),
      validate(z.strictObject({ enabled: z.boolean() }), body).enabled,
    );
  }
  @Delete(':id')
  @HttpCode(204)
  remove(@Req() req: AuthenticatedRequest, @Param('id') id: string) {
    return this.tasks.change(req.identity.userId, validate(z.uuid(), id));
  }
}
