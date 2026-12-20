import { createHmac, timingSafeEqual } from 'node:crypto';
import { Controller, Get, HttpCode, Inject, Param, Post, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import type { Knex } from 'knex';
import { z } from 'zod';
import { CONFIG, DB, type Config } from '../config';
import { DiscoveryPoller } from '../discovery/poller';
import { ApiError, validate, withinRequest } from '../http';
import { PushDelivery } from '../proactive/delivery';
import { ProactiveScheduler } from '../proactive/scheduler';
import { RadarRanking } from '../radar/ranking';
import { eligibleTopicJobs } from '../topics/jobs';
import { TopicWorker } from '../topics/worker';

const operations = z.enum(['topics', 'discovery', 'radar', 'proactive', 'notifications']);
type Operation = z.infer<typeof operations>;

@Controller('internal')
export class InternalJobs {
  constructor(@Inject(DB) private readonly db: Knex, @Inject(CONFIG) private readonly config: Config,
    private readonly topics: TopicWorker, private readonly discovery: DiscoveryPoller, private readonly radar: RadarRanking,
    private readonly proactive: ProactiveScheduler, private readonly push: PushDelivery) {}

  private authorize(req: Request, operation?: Operation) {
    const key = this.config.cronSecret;
    if (!key) throw new ApiError(404, 'NOT_FOUND', 'This route is unavailable.');
    const secret = Buffer.from(key, 'hex');
    const denied = () => new ApiError(401, 'CRON_UNAUTHORIZED', 'A job credential is required.');
    if (!operation) {
      const bearer = /^Bearer ([0-9a-fA-F]{64})$/.exec(req.get('authorization') ?? '')?.[1];
      if (!bearer || !timingSafeEqual(secret, Buffer.from(bearer, 'hex'))) throw denied();
      return;
    }
    const time = req.get('x-jarvis-cron-timestamp') ?? '';
    const signature = req.get('x-jarvis-cron-signature') ?? '';
    if (!/^\d{10}$/.test(time) || Math.abs(Date.now() / 1000 - Number(time)) > 90 ||
      !/^[0-9a-fA-F]{64}$/.test(signature)) throw denied();
    const expected = createHmac('sha256', secret).update('POST /internal/jobs/' + operation + ':' + time).digest();
    if (!timingSafeEqual(expected, Buffer.from(signature, 'hex'))) throw denied();
  }

  private async count(query: Knex.QueryBuilder) {
    const row = await this.db.from(query.clearSelect().select(this.db.raw('1')).limit(1001).as('due')).count('* as count').first();
    return Number(row?.count);
  }

  private async backlog(operation: Operation) {
    const now = new Date();
    switch (operation) {
      case 'topics': return { due: await this.count(eligibleTopicJobs(this.db, now)) };
      case 'discovery': return { due: await this.count(this.db('jarvis_sources').where({ status: 'active' }).where('next_poll_at', '<=', now)) };
      case 'radar': return { due: await this.count(this.db('jarvis_radar_state as r')
        .join('jarvis_profiles as p', 'p.user_id', 'r.user_id').join('jarvis_preferences as f', 'f.user_id', 'r.user_id')
        .join('jarvis_users as u', 'u.id', 'r.user_id').where('u.status', 'active').whereNotNull('p.onboarded_at')
        .whereRaw("f.privacy->'personalization' is distinct from 'false'::jsonb").where('r.next_run_at', '<=', now)) };
      case 'proactive': return { due: await this.count(this.db('jarvis_proactive_state').where(q =>
        q.where('next_briefing_at', '<=', now).orWhere('next_alert_at', '<=', now))) };
      case 'notifications': return { due: await this.count(this.db('jarvis_notification_history')
        .where('provider', this.push.mode).where(q => q.whereIn('state', ['queued', 'submitted']).where('next_at', '<=', now)
          .orWhere(inner => inner.where('state', 'sending').where('lease_until', '<=', now)))) };
    }
  }

  @Post('jobs/:name')
  @HttpCode(200)
  run(@Req() request: Request, @Res({ passthrough: true }) response: Response, @Param('name') name: string) {
    const operation = validate(operations, name);
    this.authorize(request, operation);
    return withinRequest(response, 25000, async signal => {
      const result = await this.execute(operation, signal);
      return { operation, deadlineReached: signal.aborted, ...result, ...await this.backlog(operation), backlogCap: 1001 };
    });
  }

  private async execute(operation: Operation, signal: AbortSignal) {
    switch (operation) {
      case 'topics': {
        const outcomes = [];
        for (let i = 0; i < 2 && !signal.aborted; i++) {
          const outcome = await this.topics.runOne(signal);
          if (outcome.state === 'idle') break;
          outcomes.push(outcome.state);
        }
        return { outcomes };
      }
      case 'discovery': {
        const results = await this.discovery.runCycle(signal, undefined, { retainLogs: false, hourly: true });
        return { outcomes: results.map(result => result.outcome) };
      }
      case 'radar': {
        const outcomes = [];
        for (let i = 0; i < 10 && !signal.aborted; i++) {
          const result = await this.radar.runOne(signal, undefined, 'local');
          if (result.outcome === 'idle') break;
          outcomes.push(result.outcome);
        }
        const advanced = [];
        for (let i = 0; i < 2 && this.radar.configured() && !signal.aborted; i++) {
          const result = await this.radar.runOne(signal, undefined, 'advanced');
          if (result.outcome === 'idle') break;
          advanced.push(result);
        }
        return { outcomes, advanced };
      }
      case 'proactive': {
        const briefings = await this.proactive.run('briefings', signal);
        return { briefings, alerts: await this.proactive.run('alerts', signal) };
      }
      case 'notifications': {
        const receipts = await this.push.receipts(signal);
        return { receipts, delivery: await this.push.process(signal) };
      }
    }
  }

  @Get('diagnostics')
  async diagnostics(@Req() request: Request) {
    this.authorize(request);
    const [sizes, jobs, counts, ai, search, cleanup] = await Promise.all([
      this.db.raw(`select c.relname as table, pg_total_relation_size(c.oid)::text as bytes from pg_class c
        join pg_namespace n on n.oid = c.relnamespace where n.nspname = current_schema() and c.relkind = 'r'
        order by pg_total_relation_size(c.oid) desc`),
      Promise.all(operations.options.map(async name => [name, await this.backlog(name)])),
      this.db.raw(`select (select count(*) from jarvis_articles)::text as articles,
        (select count(*) from jarvis_sources where status = 'active')::text as active_sources,
        (select pg_database_size(current_database()))::text as database_bytes`),
      this.db('jarvis_token_usage').whereRaw("created_at >= date_trunc('day', now() at time zone 'UTC') at time zone 'UTC'")
        .groupBy('purpose', 'simulated', 'status').select('purpose', 'simulated', 'status').count('* as requests').sum('charged_micros as charged_micros'),
      this.db('jarvis_web_search_usage').whereRaw("created_at >= date_trunc('day', now() at time zone 'UTC') at time zone 'UTC'")
        .groupBy('provider', 'status').select('provider', 'status').count('* as requests'),
      this.db.raw('select jarvis_cleanup(true, 250) as result'),
    ]);
    return { relations: sizes.rows, backlog: Object.fromEntries(jobs), counts: counts.rows[0],
      aiToday: ai, searchToday: search, cleanupDryRun: cleanup.rows[0].result };
  }
}
