import type { Response } from 'express';
import { TopicCollection } from '../topics/collection.js';
import { Body, Controller, Delete, Get, HttpCode, Inject, Param, Patch, Post, Query, Req, Res, UseGuards } from '@nestjs/common';
import type { Knex } from 'knex';
import { z } from 'zod';
import { AccessGuard } from '../auth.js';
import { CONFIG, DB, type Config } from '../config.js';
import { presentArticles } from '../discovery/controller.js';
import type { ArticleRow } from '../discovery/types.js';
import { ApiError, type AuthenticatedRequest, validate, withinRequest } from '../http.js';
import { calendarDate, uuid, watchTopic } from '../schemas.js';
import { normalized } from './candidates.js';
import { exactTopic, requireFollowSlot } from '../topics/catalog.js';
import { channelMatches, subscriptionArticles } from '../topics/signals.js';
import { RadarRanking } from './ranking.js';
import { utcDay, type Feedback, type Method, type RadarState, type RecommendationType, type Watchlist } from './types.js';

const page = z.strictObject({
  limit: z.coerce.number().int().min(1).max(30).default(12),
  offset: z.coerce.number().int().min(0).max(1200).default(0),
});
const fields = {
  topic: watchTopic.optional(),
  sourceId: uuid.optional(), priority: z.number().int().min(1).max(5).optional(), enabled: z.boolean().optional(),
};
const watchCreate = z.strictObject(fields).refine(value => !!value.topic !== !!value.sourceId, 'Choose a topic or a source.');
const watchUpdate = z.strictObject(fields).refine(value => !(value.topic && value.sourceId), 'Choose a topic or a source.');
const feedbackPatch = z.strictObject({
  vote: z.enum(['like', 'dislike']).nullable().optional(), bookmarked: z.boolean().optional(), dismissed: z.boolean().optional(),
});
const missing = () => new ApiError(404, 'NOT_FOUND', 'This item is unavailable.');
const day = 86_400_000;
const cooldown = 5 * 60_000;
const feedbackRank = 'r.score + case when f.vote = -1 then -28 when f.vote = 1 then 5 else 0 end';
type WatchInput = z.output<typeof watchUpdate>;

function feedbackView(row?: Feedback) {
  return { vote: row?.vote === 1 ? 'like' : row?.vote === -1 ? 'dislike' : null,
    bookmarked: !!row?.bookmarked_at, dismissed: !!row?.dismissed_at };
}

function listView(row: Watchlist & { source_name?: string }) {
  return { id: row.id, topic: row.topic, sourceId: row.source_id, sourceName: row.source_name ?? null,
    priority: row.priority, enabled: row.enabled, knownTopic: !!row.topic_id };
}

@Controller('radar')
@UseGuards(AccessGuard)
export class RadarController {
  constructor(@Inject(DB) private readonly db: Knex, @Inject(CONFIG) private readonly config: Config, private readonly ranking: RadarRanking, private readonly collection: TopicCollection) {}

  @Get('feed')
  async feed(@Req() { identity }: AuthenticatedRequest, @Query() raw: unknown) {
    const { limit, offset } = validate(page, raw);
    const userId = identity.userId;
    // Join privacy in the same statement as the feed read for immediate opt-out.
    const ranked = this.db('jarvis_feed as r').join('jarvis_articles as a', 'a.id', 'r.article_id')
      .join('jarvis_preferences as p', 'p.user_id', 'r.user_id')
      .leftJoin('jarvis_feedback as f', function match() {
        this.on('f.user_id', '=', 'r.user_id').andOn('f.article_id', '=', 'r.article_id');
      })
      .where({ 'r.user_id': userId, 'r.policy_version': this.ranking.policyVersion }).where('r.expires_at', '>', new Date())
      .whereNull('f.dismissed_at').whereRaw("p.privacy->'personalization' is distinct from 'false'::jsonb")
      .whereRaw("(r.method = 'heuristic' or p.privacy->'radarAiConsent' = 'true'::jsonb)")
      .whereRaw(`${feedbackRank} >= ?`, [this.config.radar.threshold]);
    const rows = await ranked.clone().select('a.*', 'r.score', 'r.explanation', 'r.recommendation_type', 'r.method', 'r.seen_at')
      .orderByRaw(feedbackRank + ' desc').orderBy('r.ranked_at', 'desc').orderBy('r.article_id').offset(offset).limit(limit + 1) as
      (ArticleRow & { score: number; explanation: string; recommendation_type: RecommendationType; method: Method; seen_at: Date | null })[];
    if (!rows.length && (!offset || !await ranked.clone().first('r.article_id'))) {
      const matches = await channelMatches(this.db, userId, new Date(), this.config.radar.maxCandidates);
      rows.push(...matches.filter(item => item.score >= this.config.radar.threshold).slice(offset));
    }
    const selected = rows.slice(0, limit);
    const [items, saved] = await Promise.all([
      presentArticles(this.db, selected),
      this.db('jarvis_feedback').where({ user_id: userId }).whereNotNull('bookmarked_at')
        .whereIn('article_id', selected.map(row => row.id)).pluck<string[]>('article_id'),
    ]);
    return { items: items.map((item, index) => {
      const row = selected[index];
      return { ...item, bookmarked: saved.includes(item.id), relevance: { score: row.score, explanation: row.explanation, recommendationType: row.recommendation_type,
        method: row.method, seenAt: row.seen_at } };
    }), hasMore: rows.length > limit };
  }

  @Get('status')
  async status(@Req() { identity }: AuthenticatedRequest) {
    return this.statusFor(identity.userId);
  }

  private async statusFor(userId: string) {
    const [settings, row] = await Promise.all([
      this.ranking.settings(userId), this.db<RadarState>('jarvis_radar_state').where({ user_id: userId })
        .first('requested_at', 'run_day', 'runs_today', 'lease_until', 'last_ranked_at', 'last_outcome'),
    ]);
    const now = Date.now();
    const runs = row && calendarDate(row.run_day) === utcDay() ? row.runs_today : 0;
    const resetAt = Date.parse(utcDay()) + day;
    const nextRequest = Math.max(row?.requested_at ? +row.requested_at + cooldown : 0,
      runs >= this.config.radar.runsPerDay ? resetAt : 0);
    return {
      personalized: settings.personalized, consent: settings.consent, scoringAvailable: this.ranking.configured(),
      schedulerEnabled: (this.config.radar.enabled || !!this.config.cronSecret) &&
        (!this.config.management.available || !!await this.db('jarvis_job_schedules').where({ name: 'radar', enabled: true }).first('name')), running: !!row?.lease_until && +row.lease_until > now,
      queued: !!row?.requested_at && (!row.last_ranked_at || +row.requested_at > +row.last_ranked_at),
      lastOutcome: row?.last_outcome ?? null, lastRankedAt: row?.last_ranked_at ?? null,
      nextRefreshAt: nextRequest > now ? new Date(nextRequest) : null,
    };
  }

  @Post('refresh')
  @HttpCode(202)
  async refresh(@Req() { identity }: AuthenticatedRequest) {
    const userId = identity.userId;
    const settings = await this.ranking.settings(userId);
    if (settings.personalized && settings.onboarded) {
      await this.db.transaction(async tx => {
        await tx('jarvis_radar_state').insert({ user_id: userId }).onConflict('user_id').ignore();
        const row = await tx<RadarState>('jarvis_radar_state').where({ user_id: userId }).forUpdate().first('requested_at', 'run_day', 'runs_today');
        const now = new Date();
        if (row?.requested_at && +row.requested_at + cooldown > +now) return;
        if (row && calendarDate(row.run_day) === utcDay() && row.runs_today >= this.config.radar.runsPerDay) return;
        await tx('jarvis_radar_state').where({ user_id: userId }).update({ requested_at: now, next_run_at: now });
      });
    }
    return this.statusFor(userId);
  }

  @Get('watchlists')
  async watchlists(@Req() { identity }: AuthenticatedRequest) {
    const rows = await this.db('jarvis_watchlists as w').leftJoin('jarvis_sources as s', 's.id', 'w.source_id')
      .where('w.user_id', identity.userId).select('w.*', { source_name: 's.name' })
      .select(this.db.raw(`exists (
        select 1 from jarvis_topic_sources m join jarvis_sources mapped on mapped.id = m.source_id
        where m.topic_id = w.topic_id and m.status = 'active' and mapped.status = 'active'
      ) as has_mapped_sources`))
      .orderBy('w.enabled', 'desc').orderBy('w.priority', 'desc').orderBy('w.created_at').orderBy('w.id').limit(40);
    return rows.map(row => ({ ...listView(row), hasMappedSources: row.has_mapped_sources === true }));
  }

  @Post('watchlists')
  async addWatch(@Req() { identity }: AuthenticatedRequest, @Body() body: unknown, @Res({ passthrough: true }) response: Response) {
    const watch = await this.writeWatch(identity.userId, validate(watchCreate, body));
    if (watch.knownTopic && watch.enabled) {
      await withinRequest(response, 2500, signal => this.collection.warm(identity.userId, signal, watch.id)).catch(() => {
        // The subscription is already saved for the next scheduled pass.
      });
    }
    return watch;
  }

  @Patch('watchlists/:id')
  async editWatch(@Req() { identity }: AuthenticatedRequest, @Param('id') id: string, @Body() body: unknown) {
    return this.writeWatch(identity.userId, validate(watchUpdate, body), validate(uuid, id));
  }

  private async writeWatch(userId: string, data: WatchInput, id?: string) {
    try {
      return await this.db.transaction(async tx => {
        await tx('jarvis_users').where({ id: userId }).forUpdate().first('id');
        const entries = () => tx<Watchlist>('jarvis_watchlists').where({ user_id: userId });
        if (data.sourceId && !await tx('jarvis_sources').where({ id: data.sourceId }).first('id')) throw missing();
        const topic = data.topic ? data.topic.normalize('NFKC').replace(/\s+/gu, ' ').trim() : data.sourceId ? null : undefined;
        const prior = id ? await entries().where({ id }).first() : undefined;
        if (id && !prior) throw missing();
        const changedLabel = data.sourceId || (topic && normalized(topic) !== prior?.normalized_topic);
        const canonicalId = changedLabel ? topic ? await exactTopic(tx, topic) : null : undefined;
        if ((changedLabel ? canonicalId : prior?.topic_id) && (data.enabled ?? prior?.enabled ?? true) &&
          !(prior?.enabled && prior.topic_id)) await requireFollowSlot(tx, userId, this.config.interests.followLimit);
        const changes = {
          topic, normalized_topic: topic ? normalized(topic) : topic, source_id: data.sourceId ?? (topic ? null : undefined),
          topic_id: canonicalId, discovery_key: changedLabel ? null : undefined,
          priority: data.priority, enabled: data.enabled, updated_at: new Date(),
        };
        if (id) {
          const [row] = await entries().where({ id }).update(changes).returning('*');
          if (!row) throw missing();
          return listView(row);
        }
        const count = await entries().count<{ count: string }[]>('* as count').first();
        if (Number(count?.count) >= 40) throw new ApiError(409, 'WATCHLIST_LIMIT', 'Your watchlist is full.');
        const [row] = await tx<Watchlist>('jarvis_watchlists').insert({ user_id: userId, ...changes }).returning('*');
        return listView(row);
      });
    } catch (error) {
      if ((error as { code?: string }).code === '23505') throw new ApiError(409, 'ALREADY_FOLLOWING', 'You already follow this item.');
      throw error;
    }
  }

  @Delete('watchlists/:id')
  @HttpCode(204)
  async deleteWatch(@Req() { identity }: AuthenticatedRequest, @Param('id') id: string) {
    if (!await this.db('jarvis_watchlists').where({ user_id: identity.userId, id: validate(uuid, id) }).delete()) throw missing();
  }

  @Get('watchlists/:id/articles')
  async watchArticles(@Req() { identity }: AuthenticatedRequest, @Param('id') id: string, @Query() raw: unknown) {
    const { limit, offset } = validate(page, raw);
    const row = await this.db<Watchlist>('jarvis_watchlists').where({ user_id: identity.userId, id: validate(uuid, id) }).first();
    if (!row) throw missing();
    const articles = await subscriptionArticles(this.db, row);
    return { items: await presentArticles(this.db, articles.slice(offset, offset + limit)), hasMore: articles.length > offset + limit };
  }

  @Get('feedback/:id')
  async feedback(@Req() { identity }: AuthenticatedRequest, @Param('id') id: string) {
    return feedbackView(await this.db<Feedback>('jarvis_feedback').where({ user_id: identity.userId, article_id: validate(uuid, id) }).first());
  }

  @Patch('feedback/:id')
  async updateFeedback(@Req() { identity }: AuthenticatedRequest, @Param('id') id: string, @Body() body: unknown) {
    const articleId = validate(uuid, id);
    const data = validate(feedbackPatch, body);
    const scope = { user_id: identity.userId, article_id: articleId };
    return this.db.transaction(async tx => {
      await tx.raw('select pg_advisory_xact_lock_shared(4849158, 81)');
      if (!await tx('jarvis_articles').where({ id: articleId }).first('id')) throw missing();
      await tx<Feedback>('jarvis_feedback').insert(scope).onConflict(['user_id', 'article_id']).ignore();
      const previous = await tx<Feedback>('jarvis_feedback').where(scope).forUpdate().first();
      const now = new Date();
      const [row] = await tx<Feedback>('jarvis_feedback').where(scope).update({
        vote: data.vote === undefined ? undefined : data.vote === null ? null : data.vote === 'like' ? 1 : -1,
        bookmarked_at: data.bookmarked === undefined ? undefined : data.bookmarked ? previous?.bookmarked_at ?? now : null,
        dismissed_at: data.dismissed === undefined ? undefined : data.dismissed ? previous?.dismissed_at ?? now : null, updated_at: now,
      }).returning('*');
      return feedbackView(row);
    });
  }

  @Patch('seen/:id')
  @HttpCode(204)
  async seen(@Req() { identity }: AuthenticatedRequest, @Param('id') id: string) {
    await this.db('jarvis_feed').where({ user_id: identity.userId, article_id: validate(uuid, id) })
      .whereNull('seen_at').update({ seen_at: new Date() });
  }

  @Get('saved')
  async saved(@Req() { identity }: AuthenticatedRequest, @Query() raw: unknown) {
    const { limit, offset } = validate(page, raw);
    const rows = await this.db('jarvis_feedback as f').join('jarvis_articles as a', 'a.id', 'f.article_id')
      .where('f.user_id', identity.userId).whereNotNull('f.bookmarked_at').select('a.*')
      .orderBy('f.bookmarked_at', 'desc').orderBy('f.article_id').offset(offset).limit(limit + 1) as ArticleRow[];
    return { items: await presentArticles(this.db, rows.slice(0, limit)), hasMore: rows.length > limit };
  }
}
