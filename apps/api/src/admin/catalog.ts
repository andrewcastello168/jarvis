import { Body, Controller, Get, Inject, Param, Patch, Post, Query, Req, UseGuards } from '@nestjs/common';
import type { Knex } from 'knex';
import { z } from 'zod';
import { AccessGuard } from '../auth.js';
import { CONFIG, DB, type Config } from '../config.js';
import { SecureFeedHttp } from '../discovery/http.js';
import { DiscoveryError } from '../discovery/types.js';
import { DiscoveryPoller } from '../discovery/poller.js';
import { sourceSpec, saveValidatedSource, validateSource } from '../discovery/registry.js';
import { type AuthenticatedRequest, validate } from '../http.js';
import { InterestValidation } from '../personalization/validation.js';
import { recentMs } from '../radar/types.js';
import { normalizeTopic, uuid } from '../schemas.js';
import { ensureCoverage, createTopic, markRadarDue } from '../topics/catalog.js';
import { publisherFeeds } from '../topics/feeds.js';
import { coverageKey, curatedFeed, dedicatedFeed } from '../topics/types.js';
import { AdminGuard, change } from './access.js';
import { listQuery } from './controller.js';
import { mergeTopics } from './merge.js';
import { conflict } from './security.js';

@Controller('admin')
@UseGuards(AccessGuard, AdminGuard)
export class CatalogController {
  constructor(
    @Inject(DB) private readonly db: Knex,
    @Inject(CONFIG) private readonly config: Config,
    private readonly validation: InterestValidation,
    private readonly poller: DiscoveryPoller,
  ) {}

  @Get('publisher-feeds')
  feeds() {
    return publisherFeeds;
  }

  @Get('topics')
  topics(@Query() query: unknown) {
    const { like, offset, filter } = listQuery(query);
    const inner = this.db('jarvis_topics as t')
      .select(
        't.id',
        't.name',
        't.paused',
        this.db.raw(`
      array(select label from jarvis_topic_aliases where topic_id=t.id and normalized_alias<>t.normalized_name order by label) as aliases,
      (select count(*) from jarvis_watchlists w where w.enabled and w.topic_id=t.id) as subscribers,
      (select count(*) from jarvis_topic_sources m join jarvis_sources s on s.id=m.source_id
       where m.topic_id=t.id and s.status='active' and m.status='active') as sources,
      (select count(*) from jarvis_articles a
        where coalesce(a.published_at, a.fetched_at) between ? and now()
          and (a.topics && array(select l.normalized_alias::text from jarvis_topic_aliases l where l.topic_id=t.id)
            or a.attribution_ids && array(select m.source_id from jarvis_topic_sources m
              join jarvis_sources s on s.id=m.source_id
              where m.topic_id=t.id and m.status='active' and s.status='active' and (
                (m.origin='operator' and ?=any(m.evidence)) or
                (m.origin='discovery' and ?=any(m.evidence)))))) as articles,
      (select state from jarvis_topic_jobs j where j.kind='coverage' and j.topic_id=t.id) as discovery`, [new Date(Date.now() - recentMs), dedicatedFeed, curatedFeed]),
      )
      .where((q) =>
        q
          .whereILike('t.name', like)
          .orWhereExists(this.db('jarvis_topic_aliases as a').whereRaw('a.topic_id=t.id').whereILike('a.label', like)),
      );
    return this.db
      .from(inner.as('catalog'))
      .modify((q) => {
        if (filter === 'paused') q.where({ paused: true });
        if (filter === 'active' || filter === 'preparing')
          q.where({ paused: false }).where('sources', filter === 'active' ? '>' : '=', 0);
      })
      .orderBy('name')
      .offset(offset)
      .limit(51);
  }

  @Post('topics')
  topic(@Req() req: AuthenticatedRequest, @Body() body: unknown) {
    const label = z.string().trim().min(2).max(80);
    const input = validate(
      z.strictObject({ id: uuid.optional(), name: label, aliases: z.array(label).max(32), paused: z.boolean() }),
      body,
    );
    const names = [input.name, ...input.aliases];
    if (
      new Set(names.map(normalizeTopic)).size !== names.length ||
      names.some((name) => !this.validation.publicLabel(name))
    ) {
      throw conflict('Use distinct public names and aliases.');
    }
    return change(
      this.db,
      req,
      'topic.saved',
      input.id ?? input.name,
      async (tx) => {
        await tx.raw('select pg_advisory_xact_lock(4849158, 71)');
        for (const name of names) {
          const hit = await this.validation.byName(name, tx);
          if (hit && hit.id !== input.id) throw conflict('An equivalent topic or alias already exists.');
        }
        const id = input.id ?? (await createTopic(tx, input.name));
        const previous = await tx('jarvis_topics').where({ id }).forUpdate().first();
        if (!previous) throw conflict('Unknown topic.');
        await tx('jarvis_topics')
          .where({ id })
          .update({
            name: input.name,
            normalized_name: normalizeTopic(input.name),
            paused: input.paused,
            updated_at: new Date(),
          });
        await tx('jarvis_topic_aliases')
          .where({ topic_id: id })
          .whereNotIn('normalized_alias', names.map(normalizeTopic))
          .delete();
        await tx('jarvis_topic_aliases')
          .insert(
            names.map((name, index) => ({
              topic_id: id,
              normalized_alias: normalizeTopic(name),
              label: name,
              origin: index ? 'operator' : 'canonical',
            })),
          )
          .onConflict('normalized_alias')
          .merge(['label', 'origin']);
        if (!input.paused) await ensureCoverage(tx, id, null);
        if (input.paused)
          await tx('jarvis_topic_jobs')
            .where({ key: coverageKey(id), state: 'running' })
            .update({ state: 'pending', lease_token: null, lease_until: null, revision: tx.raw('gen_random_uuid()') });
        await markRadarDue(tx, id);
        return { id };
      },
      { paused: input.paused, aliases: input.aliases.length },
    );
  }

  @Post('topics/merge')
  merge(@Req() req: AuthenticatedRequest, @Body() body: unknown) {
    const { from, into, digest } = validate(
      z.strictObject({
        from: uuid,
        into: uuid,
        digest: z
          .string()
          .regex(/^[a-f0-9]{64}$/)
          .optional(),
      }),
      body,
    );
    if (!digest) return this.db.transaction((tx) => mergeTopics(tx, from, into));
    return change(this.db, req, 'topic.merged', into, (tx) => mergeTopics(tx, from, into, digest), { from, into });
  }

  @Post('topics/:id/discover')
  discover(@Req() req: AuthenticatedRequest, @Param('id') raw: string) {
    const id = validate(uuid, raw);
    return change(this.db, req, 'topic.discovery', id, async (tx) => {
      if (!(await tx('jarvis_topics').where({ id, paused: false }).first())) throw conflict('Resume this topic first.');
      await ensureCoverage(tx, id, null);
      await tx('jarvis_topic_jobs')
        .where({ key: coverageKey(id) })
        .whereIn('state', ['complete', 'unavailable', 'failed'])
        .update({ state: 'pending', next_at: new Date(), failures: 0, updated_at: new Date() });
    });
  }

  @Get('sources')
  sources(@Query() query: unknown) {
    const { like, offset, filter } = listQuery(query);
    return this.db('jarvis_sources as s')
      .select(
        's.id',
        's.name',
        's.endpoint_url',
        's.status',
        's.consecutive_failures',
        's.next_poll_at',
        's.connector',
        's.last_successful_poll_at',
        's.poll_interval_seconds',
        's.last_poll_at',
        this.db.raw('(select max(validated_at) from jarvis_topic_sources where source_id=s.id) as validated_at'),
        this.db.raw(`array(select t.name from jarvis_topics t join jarvis_topic_sources m on t.id=m.topic_id
        where m.source_id=s.id and m.status='active') as channels,
        (select count(*) from jarvis_articles a where s.id=any(a.attribution_ids)) as articles`),
      )
      .where((q) => q.whereILike('s.name', like).orWhereILike('s.endpoint_url', like))
      .modify((q) => {
        if (filter === 'delayed') q.where('consecutive_failures', '>', 0);
        else if (filter !== 'all') q.where('status', filter);
      })
      .orderBy('s.name')
      .orderBy('s.id')
      .offset(offset)
      .limit(51);
  }

  @Post('sources')
  async source(@Req() req: AuthenticatedRequest, @Body() body: unknown) {
    const { topicId, wholeFeed, ...spec } = validate(
      sourceSpec.pick({ name: true, endpoint: true, intervalSeconds: true, connector: true })
        .extend({ topicId: uuid, wholeFeed: z.boolean().optional() }),
      body,
    );
    const config = this.config.discovery;
    const started = new Date();
    const validated = await validateSource(config, new SecureFeedHttp(config.maxBytes), sourceSpec.parse(spec)).catch(
      (error: unknown) => {
        if (error instanceof DiscoveryError) throw conflict(error.message);
        throw conflict('Use a reachable public HTTPS RSS, Atom or JSON Feed endpoint.');
      },
    );
    return change(this.db, req, 'source.validated', topicId, async (tx) => {
      if (!(await tx('jarvis_topics').where({ id: topicId }).first())) throw conflict('Unknown topic.');
      const created = await saveValidatedSource(tx, validated);
      const source = created ??
        (await tx('jarvis_sources').where({ endpoint_url: validated.record.endpoint_url }).first());
      if (!source || source.status !== 'active') throw conflict('This source is paused.');
      const poll = created ? await this.poller.importNewSource(tx, created, validated, started) : null;
      const evidence = wholeFeed ? ['operator', dedicatedFeed] : ['operator'];
      await tx('jarvis_topic_sources')
        .insert({
          topic_id: topicId,
          source_id: source.id,
          score: 100,
          facets: [],
          evidence,
          validated_at: new Date(),
          origin: 'operator',
        })
        .onConflict(['topic_id', 'source_id'])
        .merge({
          score: 100,
          status: 'active',
          validated_at: new Date(),
          origin: 'operator',
          ...(wholeFeed !== undefined && { evidence }),
        });
      await markRadarDue(tx, topicId);
      const recent = await tx('jarvis_articles')
        .whereRaw('attribution_ids @> array[?::uuid]', [source.id])
        .whereRaw('coalesce(published_at, fetched_at) between ? and clock_timestamp()', [new Date(Date.now() - recentMs)])
        .count('* as total').first();
      return { id: source.id, imported: poll?.metrics?.inserted ?? null, recent: Number(recent?.total) };
    }, { wholeFeed });
  }

  @Patch('sources/:id/schedule')
  schedule(@Req() req: AuthenticatedRequest, @Param('id') raw: string, @Body() body: unknown) {
    const id = validate(uuid, raw);
    const spec = validate(
      z
        .strictObject({
          intervalSeconds: z.number().int().min(60).max(86400).optional(),
          sync: z.literal(true).optional(),
        })
        .refine((v) => !!v.intervalSeconds || !!v.sync),
      body,
    );
    return change(
      this.db,
      req,
      spec.sync ? 'source.requested' : 'source.interval',
      id,
      async (tx) => {
        const row = await tx('jarvis_sources').where({ id }).forUpdate().first();
        if (!row || (spec.sync && row.status !== 'active')) throw conflict('Choose an active source.');
        const due =
          spec.sync && +row.next_poll_at > Date.now() && !(row.lease_expires_at && +row.lease_expires_at > Date.now());
        if (spec.sync) {
          const job = await tx('jarvis_job_schedules').where({ name: 'discovery' }).forUpdate().first();
          if (!job?.enabled) throw conflict('Enable article polling in Background Jobs first.');
          if (+job.next_at > Date.now())
            await tx('jarvis_job_schedules').where({ name: 'discovery' }).update({ next_at: new Date() });
        }
        if (due || spec.intervalSeconds)
          await tx('jarvis_sources')
            .where({ id })
            .update({
              ...(due && { next_poll_at: new Date() }),
              ...(spec.intervalSeconds && { poll_interval_seconds: spec.intervalSeconds }),
              updated_at: new Date(),
            });
      },
      spec,
    );
  }

  @Patch('sources/:id')
  status(@Req() req: AuthenticatedRequest, @Param('id') raw: string, @Body() body: unknown) {
    const id = validate(uuid, raw);
    const { enabled } = validate(z.strictObject({ enabled: z.boolean() }), body);
    return change(this.db, req, enabled ? 'source.enabled' : 'source.paused', id, async (tx) => {
      if (!(await this.poller.changeStatus(id, enabled, tx))) throw conflict('Unknown source.');
    });
  }
}
