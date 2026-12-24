import { Controller, Delete, Get, HttpCode, Inject, Param, Patch, Post, Query, Req, UseGuards, Body } from '@nestjs/common';
import type { Knex } from 'knex';
import { z } from 'zod';
import { AccessGuard } from '../auth.js';
import { CONFIG, DB, type Config } from '../config.js';
import { presentArticles, type PublicArticleFields } from '../discovery/controller.js';
import { ApiError, validate, type AuthenticatedRequest } from '../http.js';
import { calendarDate, uuid } from '../schemas.js';
import { PluginService } from '../plugins/service.js';
import { monitorStorage } from './monitor-storage.cjs';
import { monitorList } from './automations.js';
import { completedFeed, insightView } from './candidates.js';
import { notificationDefaults } from './config.js';
import { PushDelivery } from './delivery.js';
import { DeviceService, deviceInput } from './devices.js';
import { ProactiveEngine } from './engine.js';
import { daysAfter, localInstant, localTime } from './time.js';
import { activeFamily, day, settings, type Briefing, type Event } from './types.js';

const pageSchema = z.strictObject({ offset: z.coerce.number().int().min(0).max(1000).default(0), limit: z.coerce.number().int().min(1).max(30).default(20) });
const missing = () => new ApiError(404, 'NOT_FOUND', 'This update is unavailable.');
const summary = (row: Briefing) => ({
  id: row.id, kind: row.kind, localDate: calendarDate(row.local_date), timezone: row.timezone,
  scheduledTime: row.content?.scheduledTime, status: row.status, method: row.method, generatedAt: row.generated_at,
});

@Controller()
@UseGuards(AccessGuard)
export class ProactiveController {
  constructor(@Inject(DB) private readonly db: Knex, @Inject(CONFIG) private readonly config: Config,
    private readonly engine: ProactiveEngine, private readonly devices: DeviceService, private readonly delivery: PushDelivery, private readonly plugins: PluginService) {}

  private briefings(user: string, now = new Date()) {
    return this.db<Briefing>('jarvis_briefings').where({ user_id: user }).where('expires_at', '>', now);
  }

  private events(user: string) {
    return this.db<Event>('jarvis_notifications').where({ user_id: user }).where('expires_at', '>', new Date());
  }

  private async briefingView(row: Briefing, personalized: boolean) {
    const refs = personalized && row.status === 'ready' ? row.content.articles ?? [] : [];
    const raw = refs.length ? await this.db<PublicArticleFields>('jarvis_articles').whereIn('id', refs.map(item => item.id))
      .select('id', 'source_id', 'canonical_url', 'title', 'excerpt', 'author', 'topics', 'published_at', 'fetched_at', 'attribution_ids') : [];
    const records = new Map((await presentArticles(this.db, raw)).map(article => [article.id, article]));
    return {
      ...summary(row),
      articles: refs.flatMap(ref => {
        const article = records.get(ref.id);
        return article ? [{ ...article, excerpt: ref.excerpt }] : [];
      }),
      monitors: personalized && row.content.monitors?.length && await monitorStorage(this.db) === 'ready' ? (await monitorList(this.db,row.user_id)
        .where('m.enabled',true).whereIn('m.id',row.content.monitors.map(m=>m.id)))
        .map(item=>({id:item.id,topic:item.topic,kind:item.kind,at:row.content.monitors!.find(m=>m.id===item.id)!.at})) : [],
      lapseStatus: personalized ? row.content.lapseStatus : undefined,
      pluginActivity: personalized && row.content.pluginExecutionId ? await this.plugins.briefingView(row.user_id, row.content.pluginExecutionId) : null,
      insight: personalized && row.content.insight ? await insightView(this.db, row.user_id, row.content.insight) : null,
    };
  }

  @Get('briefings/latest')
  async latest(@Req() { identity }: AuthenticatedRequest) {
    const current = await settings(this.db, identity.userId);
    const now = new Date();
    const schedulerEnabled = this.config.proactive.automaticPerDay > 0 && (this.config.proactive.enabled || !!this.config.cronSecret) &&
      (!this.config.management.available || !!await this.db('jarvis_job_schedules').where({ name: 'proactive', enabled: true }).first('name'));
    const insight = current?.personalized && current.prefs.personalInsights ? await this.latestInsight(identity.userId) : null;
    const date = localTime(now, current?.zone ?? 'UTC').day;
    const row = await this.briefings(identity.userId, now).where({ local_date: date }).orderBy('created_at', 'desc').orderBy('kind', 'desc').first();
    if (!current?.prefs.briefing) return { state: 'disabled',
      briefing: row?.status === 'ready' ? await this.briefingView(row,current?.personalized === true) : null,
      nextAt: null, insight, schedulerEnabled, briefingLocalTime: current?.prefs.briefingTime ?? notificationDefaults.briefingTime };
    const previous = row?.status !== 'ready' ? await this.briefings(identity.userId, now)
      .where({ status: 'ready', kind: 'daily' }).where('local_date', '<', date).orderBy('local_date', 'desc').first() : undefined;
    return {
      previous: previous ? summary(previous) : null,
      state: row?.status ?? 'waiting', briefing: row ? await this.briefingView(row, current.personalized) : null, insight,
      nextAt: localInstant(row?.status === 'ready' || row?.status === 'failed' ? daysAfter(date, 1) : date, current.prefs.briefingTime, current.zone), schedulerEnabled, briefingLocalTime: current.prefs.briefingTime,
    };
  }

  @Get('briefings')
  async history(@Req() { identity }: AuthenticatedRequest, @Query() raw: unknown) {
    const { offset, limit } = validate(pageSchema, raw);
    const rows = await this.briefings(identity.userId).orderBy('local_date', 'desc').orderBy('created_at', 'desc')
      .orderBy('id').offset(offset).limit(limit + 1);
    return { items: rows.slice(0, limit).map(summary), hasMore: rows.length > limit };
  }

  @Get('briefings/:id')
  async detail(@Req() { identity }: AuthenticatedRequest, @Param('id') id: string) {
    const row = await this.briefings(identity.userId).where({ id: validate(uuid, id) }).first();
    if (!row) throw missing();
    const current = await settings(this.db, identity.userId);
    return this.briefingView(row, current?.personalized === true);
  }

  @Post('briefings/refresh')
  @HttpCode(202)
  refresh(@Req() { identity }: AuthenticatedRequest) {
    return this.engine.enqueue(identity.userId);
  }

  private async latestInsight(user: string) {
    const rows = await this.events(user).where({ kind: 'insight' }).orderBy('created_at', 'desc').limit(3);
    for (const row of rows) {
      if (row.evidence) {
        const insight = await insightView(this.db, user, row.evidence);
        if (insight) return insight;
      }
    }
    return null;
  }

  @Get('notifications/insight')
  async insight(@Req() { identity }: AuthenticatedRequest) {
    const current = await settings(this.db, identity.userId);
    return { insight: current?.personalized && current.prefs.personalInsights ? await this.latestInsight(identity.userId) : null };
  }

  private async viewEvent(row: Event, personalized: boolean) {
    const insight = personalized && row.evidence ? await insightView(this.db, row.user_id, row.evidence) : null;
    const related = row.related_articles.length && personalized
      ? await completedFeed(this.db, row.user_id, new Date()).whereIn('a.id', row.related_articles).select('a.id', 'a.title') : [];
    return {
      id: row.id, kind: row.kind, title: insight?.title ?? row.title, body: insight?.body ?? row.body,
      createdAt: row.created_at, readAt: row.read_at, related,
      target: row.briefing_id ? { kind: 'briefing', id: row.briefing_id } : row.article_id ? { kind: 'article', id: row.article_id } : insight?.target ?? null,
    };
  }

  @Get('notifications')
  async notifications(@Req() { identity }: AuthenticatedRequest, @Query() raw: unknown) {
    const { offset, limit, kind, unread } = validate(pageSchema.extend({
      kind: z.enum(['radar', 'insight', 'briefing']).optional(), unread: z.literal('true').optional(),
    }), raw);
    const current = await settings(this.db, identity.userId);
    const query = this.events(identity.userId);
    if (kind) query.where({ kind });
    if (unread) query.whereNull('read_at');
    const rows = await query.orderBy('created_at', 'desc').orderBy('id').offset(offset).limit(limit + 1);
    return { items: await Promise.all(rows.slice(0, limit).map(row => this.viewEvent(row, current?.personalized === true))), hasMore: rows.length > limit };
  }

  @Get('notifications/unread')
  async unread(@Req() { identity }: AuthenticatedRequest) {
    const row = await this.events(identity.userId).whereNull('read_at').count<{ total: string }[]>('* as total').first();
    return { count: Number(row?.total ?? 0) };
  }

  @Get('notifications/delivery')
  async status(@Req() { identity }: AuthenticatedRequest) {
    const now = new Date();
    const [count, last, current] = await Promise.all([
      this.db('jarvis_devices as d').where({ 'd.user_id': identity.userId }).whereNull('d.revoked_at')
        .where('d.last_seen_at', '>=', new Date(+now - 60 * day))
        .whereExists(activeFamily(this.db, now).whereRaw('s.user_id = d.user_id and s.family_id = d.family_id').select(1))
        .count('* as total').first(),
      this.db('jarvis_notification_history').where({ user_id: identity.userId })
        .orderBy('created_at', 'desc').first('state', 'provider', 'updated_at'),
      settings(this.db, identity.userId),
    ]);
    return { mode: this.delivery.mode, briefingLocalTime: current?.prefs.briefingTime ?? notificationDefaults.briefingTime,
      briefingAiAvailable: this.config.proactive.briefingAiEnabled, activeDevices: Number(count?.total ?? 0),
      latestAttempt: last ? { state: last.state === 'sending' ? 'queued' : last.state, mode: last.provider, updatedAt: last.updated_at } : null };
  }

  @Get('notifications/:id')
  async notification(@Req() { identity }: AuthenticatedRequest, @Param('id') id: string) {
    const row = await this.events(identity.userId).where({ id: validate(uuid, id) }).first();
    if (!row) throw missing();
    const current = await settings(this.db, identity.userId);
    return this.viewEvent(row, current?.personalized === true);
  }

  @Patch('notifications/read-all')
  @HttpCode(204)
  async readAll(@Req() { identity }: AuthenticatedRequest) {
    const now = new Date();
    await this.events(identity.userId).whereNull('read_at').update({ read_at: now, updated_at: now });
  }

  @Patch('notifications/:id/read')
  @HttpCode(204)
  async read(@Req() { identity }: AuthenticatedRequest, @Param('id') id: string) {
    const now = new Date();
    const count = await this.events(identity.userId).where({ id: validate(uuid, id) })
      .update({ read_at: this.db.raw('coalesce(read_at, ?::timestamptz)', [now]), updated_at: now });
    if (!count) throw missing();
  }

  @Post('devices')
  @HttpCode(200)
  register(@Req() { identity }: AuthenticatedRequest, @Body() body: unknown) {
    return this.devices.register(identity, validate(deviceInput, body));
  }

  @Delete('devices/:installation')
  @HttpCode(204)
  async revoke(@Req() { identity }: AuthenticatedRequest, @Param('installation') id: string) {
    await this.devices.revoke(identity, validate(uuid, id));
  }
}
