import { endpointUrl } from '../discovery/urls.js';
import { seal } from './security.js';
import { randomUUID } from 'node:crypto';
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
  UseGuards,
} from '@nestjs/common';
import type { Knex } from 'knex';
import { z } from 'zod';
import { AccessGuard } from '../auth.js';
import { CONFIG, DB, type Config } from '../config.js';
import { type AuthenticatedRequest, validate } from '../http.js';
import { PluginService } from '../plugins/service.js';
import { JobRunner } from '../internal/jobs.js';
import { operations } from '../internal/schedules.js';
import { clock } from '../proactive/config.js';
import { uuid } from '../schemas.js';
import { actor, AdminGuard, change } from './access.js';
import { conflict, denied } from './security.js';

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
    private readonly plugins: PluginService,
  ) {}

  @Get('overview')
  async overview(@Req() { identity }: AuthenticatedRequest) {
    const started = performance.now();
    const admin = await actor(this.db, identity.userId);
    const profile = await this.db('jarvis_profiles').where({ user_id: identity.userId }).first('display_name');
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
    const { checked_at, enabled, last_run } = await this.db('jarvis_job_schedules')
      .where({ name: 'proactive' })
      .first(
        'enabled',
        this.db.raw(`clock_timestamp() as checked_at, (select max(finished_at) from jarvis_job_runs
        where name = 'proactive' and actor_id is null and status = 'completed') as last_run`),
      );
    return {
      admin: { ...admin, displayName: profile?.display_name },
      counts,
      trend,
      recent,
      checkedAt: checked_at,
      queryMs: Math.round(performance.now() - started),
      configured: !!this.config.cronSecret || this.config.proactive.enabled,
      automatic: enabled && this.config.proactive.automaticPerDay > 0,
      lastRun: last_run,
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
        this.db.raw(`(select count(*) from jarvis_token_usage a where a.user_id=u.id and access_mode=u.ai_access
          and a.created_at >= date_trunc('day',now() at time zone 'UTC') at time zone 'UTC') as today_requests,
          (select coalesce(sum(input_tokens+output_tokens),0) from jarvis_token_usage a where a.user_id=u.id and access_mode=u.ai_access
          and a.created_at >= date_trunc('day',now() at time zone 'UTC') at time zone 'UTC') as today_tokens`),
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
    const details: Record<string, unknown> = { after: values, revoke, result: 'saved' };
    return change(
      this.db,
      req,
      revoke ? 'sessions.revoked' : 'user.updated',
      id,
      async (tx, owner) => {
        const user = await tx('jarvis_users')
          .where({ id })
          .forUpdate()
          .first('role', 'status', 'ai_access', 'ai_tokens', 'ai_requests');
        if (user) details.before = Object.fromEntries(Object.keys(values).map((key) => [key, user[key]]));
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
              ...(values.ai_access &&
                values.ai_access !== 'byok' && { personal_key: null, personal_provider: null }),
            });
        if (revoke || roleChange || values.status === 'disabled') {
          await tx('jarvis_sessions')
            .where({ user_id: id })
            .whereNull('revoked_at')
            .update({ revoked_at: new Date() });
        }
      },
      details,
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
    const costs = await this.db('jarvis_token_usage')
      .where('created_at', '>=', since)
      .groupBy('cost_kind', 'access_mode', 'simulated')
      .select('cost_kind', 'access_mode', 'simulated')
      .sum('charged_micros as micros');
    const budgets = await this.db('jarvis_budgets')
      .where({ scope_key: 'application' })
      .select(
        'period',
        'limit_micros',
        this.db.raw(`(select coalesce(sum(charged_micros),0) from jarvis_token_usage
        where access_mode='managed' and not simulated and created_at >= date_trunc(case when period='daily'
        then 'day' else 'month' end, now() at time zone 'UTC') at time zone 'UTC') as spent`),
      );
    return { features, users, costs, budgets };
  }

  @Get('integrations')
  async integrations() {
    const plugin = await this.db('jarvis_plugins').where({ slug: 'lapse' }).first('status', 'tested_at', 'test_ok');
    return {
      enabled: plugin.status === 'approved',
      configured: this.plugins.live,
      origin: this.config.plugins.oauth?.origin,
      redirect: this.config.plugins.oauth?.redirect,
      client: this.config.plugins.oauth?.client,
      editable: !!this.config.plugins.key && !!this.config.credentialKey,
      simulated: this.config.plugins.mode === 'mock',
      testedAt: plugin.tested_at,
      testOk: plugin.test_ok,
    };
  }

  @Put('integrations/lapse/config')
  configureLapse(@Req() req: AuthenticatedRequest, @Body() body: unknown) {
    const { origin, client, redirect, secret } = validate(
      z.strictObject({
        origin: z.string().max(512),
        client: z.string().regex(/^[A-Za-z0-9._-]{1,128}$/),
        redirect: z.string().max(512),
        secret: z
          .string()
          .min(16)
          .max(4096)
          .regex(/^[!-~]+$/),
      }),
      body,
    );
    return change(this.db, req, 'integration.configured', 'lapse', async (tx, owner) => {
      if (!owner) throw denied();
      if (!this.config.plugins.key) throw conflict('Set the plugin encryption key first.');
      try {
        if (
          endpointUrl(origin).origin !== origin ||
          endpointUrl(redirect).origin + '/plugins/lapse/callback' !== redirect
        )
          throw Error();
      } catch {
        throw conflict('Provide the HTTPS issuer origin and exact JARVIS callback URL.');
      }
      const current = this.config.plugins.oauth;
      if (
        (origin !== current?.origin || client !== current?.client || redirect !== current?.redirect) &&
        (await tx('jarvis_plugin_connections').where({ mode: 'live', state: 'active' }).first('id'))
      )
        throw conflict('Disconnect active accounts before changing issuer, client or callback.');
      await tx('jarvis_system').update({
        lapse_config: {
          origin,
          client,
          redirect,
          secret: seal(this.config.credentialKey, 'lapse/' + origin + '/' + client, secret),
        },
        version: tx.raw('version+1'),
      });
      await tx('jarvis_plugins').where({ slug: 'lapse' }).update({ tested_at: null, test_ok: null });
    });
  }

  @Put('integrations/lapse')
  integration(@Req() req: AuthenticatedRequest, @Body() body: unknown) {
    const { enabled } = validate(z.strictObject({ enabled: z.boolean() }), body);
    return change(
      this.db,
      req,
      'integration.changed',
      'lapse',
      async (tx, owner) => {
        if (!owner) throw denied();
        const [plugin] = await tx('jarvis_plugins')
          .where({ slug: 'lapse' })
          .update({
            status: enabled ? 'approved' : 'disabled',
            updated_at: new Date(),
            tested_at: null,
            test_ok: null,
          })
          .returning('id');
        if (!enabled) await tx('jarvis_plugin_oauth').where({ plugin_id: plugin.id }).delete();
      },
      { enabled },
    );
  }

  @Post('integrations/lapse/test')
  @HttpCode(200)
  testIntegration(@Req() req: AuthenticatedRequest) {
    return change(this.db, req, 'integration.checked', 'lapse', async (tx, owner) => {
      if (!owner) throw denied();
      if (
        !this.plugins.live ||
        !(await tx('jarvis_plugins').where({ slug: 'lapse', status: 'approved' }).forUpdate().first())
      )
        throw conflict('Enable and configure Lapse first.');
      const ok = await this.plugins.health().catch(() => false);
      await tx('jarvis_plugins').where({ slug: 'lapse' }).update({ tested_at: new Date(), test_ok: ok });
      return { ok };
    });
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
        's.requested_at',
        's.retry_at',
        's.attempts',
        's.heartbeat_at',
        this.db
          .raw(`(select max(finished_at) from jarvis_job_runs r where r.name=s.name and actor_id is null and status='completed') as success_at,
          (select max(finished_at) from jarvis_job_runs r where r.name=s.name and actor_id is null and status in ('failed','partial','interrupted')) as failure_at`),
        this.db.raw(`(select array_agg(sample.due order by sample.started_at desc)
           from (select (r.details->>'remaining')::integer as due, r.started_at
             from jarvis_job_runs r where r.name=s.name and r.actor_id is null and r.details->>'remaining' is not null
             order by r.started_at desc limit 3) sample) as samples`),
        this.db.raw(
          '(select row_to_json(r) from jarvis_job_runs r where r.name=s.name order by started_at desc limit 1) as last',
        ),
      )
      .orderBy('s.name');
    const runs = await this.db('jarvis_job_runs').orderBy('started_at', 'desc').limit(100);
    const queues = await Promise.all(
      schedules.map(async (row) => ({
        ...row,
        ...(await this.jobs.backlog(row.name)),
        growing: row.samples?.length === 3 && row.samples[0] > row.samples[1] && row.samples[1] > row.samples[2],
        stale: row.enabled && row.heartbeat_at && Date.now() - +row.heartbeat_at > (row.minutes + 3) * 60000,
      })),
    );
    return { schedules: queues, runs, configured: !!this.config.cronSecret || this.config.proactive.enabled };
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
  run(@Req() req: AuthenticatedRequest, @Param('name') raw: string) {
    const name = validate(operations, raw);
    const detail = { request: randomUUID() };
    return change(
      this.db,
      req,
      'job.queued',
      name,
      async (tx) => {
        const job = await tx('jarvis_job_schedules').where({ name }).forUpdate().first();
        if (!job?.enabled || +job.lease_until > Date.now()) throw conflict('This schedule is paused or running.');
        if (job.request_id) detail.request = job.request_id;
        else
          await tx('jarvis_job_schedules').where({ name }).update({
            request_id: detail.request,
            requested_at: new Date(),
            requested_by: req.identity.userId,
            attempts: 0,
          });
        return { queued: true, id: detail.request };
      },
      detail,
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
