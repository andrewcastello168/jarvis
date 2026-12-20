import {
  Body,
  Controller,
  Get,
  HttpCode,
  Inject,
  Param,
  Patch,
  Post,
  Put,
  Query,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import type { Knex } from 'knex';
import type { Response } from 'express';
import { z } from 'zod';
import { AccessGuard } from '../auth';
import { CONFIG, DB, type Config } from '../config';
import { type AuthenticatedRequest, validate, withinRequest } from '../http';
import { JobRunner } from '../internal/jobs';
import { operations } from '../internal/schedules';
import { clock } from '../proactive/config';
import { uuid } from '../schemas';
import { actor, AdminGuard, change } from './access';
import { conflict, denied } from './security';

const limit = z.number().int().min(0).max(1_000_000_000).nullable();
const userPatch = z
  .strictObject({
    role: z.enum(['admin', 'user', 'owner']).optional(),
    status: z.enum(['active', 'disabled']).optional(),
    ai_access: z.enum(['managed', 'byok', 'disabled']).optional(),
    ai_requests: limit.optional(),
    ai_tokens: limit.optional(),
    revoke: z.literal(true).optional(),
  })
  .refine((input) => Object.keys(input).length > 0);
const system = z.strictObject({
  recommendations: z.number().int().min(3).max(12),
  aiRequests: z.number().int().min(0).max(100),
  followLimit: z.number().int().min(1).max(40),
  briefings: z.number().int().min(0).max(1),
  briefingTime: clock,
  registration: z.boolean(),
  allowByok: z.boolean(),
  retention: z.number().int().min(7).max(365),
});

export function listQuery(input: unknown) {
  const { q, offset, filter } = validate(
    z.strictObject({
      q: z.string().trim().max(120).default(''),
      offset: z.coerce.number().int().min(0).max(1000000).default(0),
      filter: z.string().max(20).default('all'),
    }),
    input,
  );
  return { like: '%' + q.replace(/[\\%_]/g, '\\$&') + '%', offset, filter };
}

@Controller('admin')
@UseGuards(AccessGuard, AdminGuard)
export class AdminController {
  constructor(
    @Inject(DB) private readonly db: Knex,
    @Inject(CONFIG) private readonly config: Config,
    private readonly jobs: JobRunner,
  ) {}

  @Get('overview')
  async overview(@Req() { identity }: AuthenticatedRequest) {
    const started = performance.now();
    const admin = await actor(this.db, identity.userId);
    const counts = (
      await this.db.raw(`select
      (select count(*) from jarvis_users where status='active') as accounts,
      (select count(*) from jarvis_topics) as topics,
      (select count(*) from jarvis_sources where status='active') as sources,
      (select count(*) from jarvis_articles) as articles,
      (select count(*) from jarvis_sources where consecutive_failures>0 and status='active') as retries,
      (select count(*) from jarvis_topic_jobs where state in ('pending','running','retry')) as preparing,
      (select count(*) from jarvis_job_runs where status in ('failed','interrupted','partial') and started_at >= now()-interval '24 hours') as failures,
      (select count(*) from jarvis_providers where enabled and key <> 'mock') as providers`)
    ).rows[0];
    const trend = (
      await this.db.raw(`select d::date as day, coalesce(sum(input_tokens+output_tokens),0) as tokens
      from generate_series(current_date-6,current_date,interval '1 day') d left join jarvis_token_usage u
      on u.created_at >= d and u.created_at < d+interval '1 day' group by d order by d`)
    ).rows;
    const recent = await this.db('jarvis_admin_audit').orderBy('id', 'desc').limit(6);
    const { checked_at, enabled, last_run } = await this.db('jarvis_job_schedules').where({ name: 'proactive' })
      .first('enabled', this.db.raw(`clock_timestamp() as checked_at, (select max(finished_at) from jarvis_job_runs
        where name = 'proactive' and actor_id is null and status = 'completed') as last_run`));
    return {
      admin, counts, trend, recent, checkedAt: checked_at, queryMs: Math.round(performance.now() - started),
      configured: !!this.config.cronSecret || this.config.proactive.enabled,
      automatic: enabled && this.config.proactive.automaticPerDay > 0, lastRun: last_run,
    };
  }

  @Get('users')
  users(@Query() query: unknown) {
    const { like, offset, filter } = listQuery(query);
    return this.db('jarvis_users as u')
      .join('jarvis_profiles as p', 'p.user_id', 'u.id')
      .where((q) => q.whereILike('p.display_name', like).orWhereILike('u.email', like))
      .modify((q) => {
        if (filter === 'suspended' || filter === 'active')
          q.where('u.status', filter === 'suspended' ? 'disabled' : 'active');
        else if (filter !== 'all') q.where((inner) => inner.where('u.role', filter).orWhere('u.ai_access', filter));
      })
      .select(
        'u.id',
        'u.email',
        'p.display_name',
        'u.status',
        'u.role',
        'u.ai_access',
        'u.ai_requests',
        'u.ai_tokens',
        this.db.raw(`
        (select count(*) from jarvis_watchlists w where w.user_id=u.id and w.enabled and w.topic_id is not null) as following,
        (select count(*) from jarvis_sessions s where s.user_id=u.id and revoked_at is null and rotated_at is null and expires_at>now()) as sessions,
        (select coalesce(sum(input_tokens+output_tokens),0) from jarvis_token_usage a where a.user_id=u.id) as tokens`),
      )
      .orderBy('u.created_at', 'desc')
      .orderBy('u.id')
      .offset(offset)
      .limit(51);
  }

  @Patch('users/:id')
  update(@Req() req: AuthenticatedRequest, @Param('id') raw: string, @Body() body: unknown) {
    const id = validate(uuid, raw);
    const { revoke, ...values } = validate(userPatch, body);
    return change(
      this.db,
      req,
      revoke ? 'sessions.revoked' : 'user.updated',
      id,
      async (tx, owner) => {
        const user = await tx('jarvis_users').where({ id }).forUpdate().first('role', 'status', 'ai_access');
        if (!user || (!owner && user.role !== 'user')) throw denied();
        if (
          user.role === 'owner' &&
          (revoke || values.status === 'disabled' || (values.role && values.role !== 'owner'))
        )
          throw denied();
        const roleChange = values.role && values.role !== user.role;
        if (roleChange && (!owner || values.role === 'owner')) throw denied();
        if (values.ai_access === 'byok' && !this.config.management.allowByok)
          throw conflict('Personal API keys are disabled.');
        if (Object.keys(values).length)
          await tx('jarvis_users')
            .where({ id })
            .update({
              ...values,
              updated_at: new Date(),
              ...(values.ai_access && values.ai_access !== 'byok' && { personal_key: null, personal_provider: null }),
            });
        if (revoke || roleChange || values.status === 'disabled') {
          await tx('jarvis_sessions').where({ user_id: id }).whereNull('revoked_at').update({ revoked_at: new Date() });
        }
      },
      { ...values, revoke },
    );
  }

  @Get('usage')
  async usage(@Query('days') raw: unknown) {
    const days = validate(z.coerce.number().int().min(1).max(90).default(7), raw);
    const since = new Date(Date.now() - (days - 1) * 86400000);
    since.setUTCHours(0, 0, 0, 0);
    const base = () =>
      this.db('jarvis_token_usage as u')
        .where('u.created_at', '>=', since)
        .select(
          this.db.raw(
            'count(*) as requests, coalesce(sum(input_tokens),0) + coalesce(sum(output_tokens),0) as tokens, coalesce(sum(charged_micros),0) as micros',
          ),
        );
    const features = await base()
      .select('purpose', 'provider_key', 'model_id', 'access_mode', 'simulated')
      .groupBy('purpose', 'provider_key', 'model_id', 'access_mode', 'simulated')
      .orderBy('tokens', 'desc');
    const users = await base()
      .leftJoin('jarvis_profiles as p', 'p.user_id', 'u.user_id')
      .select('p.display_name', 'u.user_id', 'u.access_mode')
      .groupBy('p.display_name', 'u.user_id', 'u.access_mode')
      .orderBy('tokens', 'desc')
      .limit(500);
    return { features, users };
  }

  @Get('system')
  async settings() {
    const config = this.config;
    const { settings, owner_id } = await this.db('jarvis_system').first();
    const { briefing_local_time } = await this.db('jarvis_proactive_policy').first();
    return {
      owner: owner_id,
      encryption: !!config.credentialKey,
      settings: {
        recommendations: config.interests.target,
        aiRequests: config.ai.recommendationDaily,
        followLimit: config.interests.followLimit,
        briefings: config.proactive.automaticPerDay,
        allowByok: false,
        registration: true,
        retention: 7,
        ...settings,
        briefingTime: briefing_local_time.slice(0, 5),
      },
    };
  }

  @Put('system')
  changeSettings(@Req() req: AuthenticatedRequest, @Body() body: unknown) {
    const { briefingTime, ...settings } = validate(system, body);
    return change(
      this.db,
      req,
      'system.updated',
      'settings',
      async (tx, owner) => {
        if (!owner) throw denied();
        if (settings.allowByok && !this.config.credentialKey)
          throw conflict('Configure the server credential encryption key first.');
        await tx('jarvis_system').update({ settings, version: tx.raw('version+1') });
        await tx('jarvis_proactive_policy')
          .whereNot({ briefing_local_time: briefingTime })
          .update({ briefing_local_time: briefingTime });
      },
      { briefingTime, ...settings },
    );
  }

  @Get('jobs')
  async schedules() {
    const schedules = await this.db('jarvis_job_schedules as s')
      .select(
        's.name',
        's.enabled',
        's.minutes',
        's.next_at',
        's.lease_until',
        this.db.raw(
          '(select row_to_json(r) from jarvis_job_runs r where r.name=s.name order by started_at desc limit 1) as last',
        ),
      )
      .orderBy('s.name');
    const runs = await this.db('jarvis_job_runs').orderBy('started_at', 'desc').limit(100);
    return { schedules, runs, configured: !!this.config.cronSecret || this.config.proactive.enabled };
  }

  @Put('jobs/:name')
  configure(@Req() req: AuthenticatedRequest, @Param('name') raw: string, @Body() body: unknown) {
    const name = validate(operations, raw);
    const input = validate(
      z.strictObject({
        enabled: z.boolean(),
        minutes: ['proactive', 'notifications'].includes(name) ? z.literal(1) : z.number().int().min(1).max(10080),
      }),
      body,
    );
    return change(
      this.db,
      req,
      'schedule.changed',
      name,
      async (tx) => {
        await tx('jarvis_job_schedules')
          .where({ name })
          .update({ ...input, next_at: new Date() });
      },
      input,
    );
  }

  @Post('jobs/:name/run')
  @HttpCode(200)
  run(@Req() req: AuthenticatedRequest, @Param('name') raw: string, @Res({ passthrough: true }) res: Response) {
    return withinRequest(res, 25000, (signal) =>
      this.jobs.dispatch(validate(operations, raw), signal, req.identity.userId),
    );
  }

  @Get('audit')
  logs(@Query() query: unknown) {
    const { like, offset } = listQuery(query);
    return this.db('jarvis_admin_audit as a')
      .leftJoin('jarvis_users as u', 'u.id', 'a.actor_id')
      .where((q) =>
        q
          .whereILike('u.email', like)
          .orWhereILike('a.action', like)
          .orWhereILike('a.target', like)
          .orWhereRaw('a.actor_id::text ilike ?', [like]),
      )
      .select('a.*', 'u.email')
      .orderBy('a.id', 'desc')
      .offset(offset)
      .limit(51);
  }
}
