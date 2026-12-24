import { scheduled } from '../internal/schedules.js';
import { Inject, Injectable, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { setTimeout as delay } from 'node:timers/promises';
import type { Knex } from 'knex';
import type { Purpose } from '../ai/config.js';
import { AiFailure, type Message, type StructuredOutput } from '../ai/contracts.js';
import { BrainService } from '../ai/service.js';
import { CONFIG, DB, type Config } from '../config.js';
import { SecureFeedHttp } from '../discovery/http.js';
import { saveValidatedSource, sourceSpec, validateSource, type ValidatedSource } from '../discovery/registry.js';
import type { FeedTransport, Source } from '../discovery/types.js';
import { normalized, words } from '../radar/candidates.js';
import { fingerprint } from '../radar/types.js';
import { TopicCatalog, assessCoverage, createTopic, ensureCoverage, exactTopic, freshMappings, markRadarDue, topicDemand } from './catalog.js';
import { Deferred, Fenced, TopicJobs, type Lease } from './jobs.js';
import { expandPrompt, expansion, relevancePrompt, resolution, resolvePrompt, sourceDecision } from './scoring.js';
import { advertisedFeeds, BraveWebSearch, MockWebSearch, searchCandidate, type WebSearchProvider } from './search.js';
import { connectFeeds } from './feeds.js';
import { curatedFeed, cooldownMs, corroboratedAlias, dedicatedFeed, type Review, type Subscription, type Topic } from './types.js';

export const TOPIC_TRANSPORT = Symbol('TOPIC_TRANSPORT');
export type TopicTransport = { feed: FeedTransport; publisher: Pick<SecureFeedHttp, 'publisherHome'>; search?: WebSearchProvider };
type Evidence = { facets: string[]; evidence: string[]; score: number };
type Prompt = { messages: Message[]; structured: StructuredOutput };

function production(config: Config): TopicTransport {
  const pages = new SecureFeedHttp(262144);
  const search = config.topics.mode === 'brave' && config.topics.key ? new BraveWebSearch(config.topics.key, pages) :
    config.topics.mode === 'mock' ? new MockWebSearch() : undefined;
  return { feed: new SecureFeedHttp(config.discovery.maxBytes), publisher: pages, search };
}

function terms(value: string) {
  return words(value, 90).map(word => word.length > 4 && /s$/.test(word) ? word.slice(0, -1) : word);
}

export function sourceEvidence(publicText: string, topic: Topic): Evidence {
  const haystack = new Set(terms(publicText));
  const pool = topic.facets.length ? topic.facets : [topic.name];
  const facets = pool.filter(facet => {
    const needles = terms(facet);
    return needles.length > 0 && needles.every(word => haystack.has(word));
  });
  const evidence = [...new Set([topic.name, ...topic.keywords, ...pool].flatMap(terms))]
    .filter(word => haystack.has(word)).slice(0, 8);
  const score = facets.length ? Math.min(100, 74 + facets.length * 5 + evidence.length * 2)
    : evidence.length >= 2 ? 58 : 0;
  return { facets, evidence, score };
}

@Injectable()
export class TopicWorker implements OnModuleInit, OnModuleDestroy {
  private readonly jobs: TopicJobs;
  private readonly transport: TopicTransport;
  private readonly stop = new AbortController();
  private timer?: ReturnType<typeof setInterval>;
  private scheduled?: Promise<unknown>;
  private active?: { actor: string; control: AbortController; done: Promise<void> };

  constructor(@Inject(DB) private readonly db: Knex, @Inject(CONFIG) private readonly config: Config,
    @Inject(TOPIC_TRANSPORT) transport: TopicTransport | null, private readonly brain: BrainService,
    private readonly catalog: TopicCatalog) {
    this.jobs = new TopicJobs(db, config);
    this.transport = transport ?? production(config);
  }

  onModuleInit() {
    if (!this.config.topics.enabled) return;
    const tick = () => {
      if (this.scheduled || this.stop.signal.aborted) return;
      this.scheduled = scheduled(this.db, this.config, 'topics', () => this.runCycle(this.stop.signal, 1)).catch(() => {
        console.error('JARVIS topic discovery cycle did not complete.');
      }).finally(() => { this.scheduled = undefined; });
    };
    this.timer = setInterval(tick, this.config.topics.tickMs);
    this.timer.unref();
    tick();
  }

  async onModuleDestroy() {
    clearInterval(this.timer);
    this.stop.abort();
    await this.scheduled;
  }

  async yieldToChat(userId: string) {
    const active = this.active;
    if (!active || (this.config.ai.appConcurrency > 1 && active.actor !== userId)) return;
    active.control.abort();
    await Promise.race([active.done, delay(700)]);
  }

  async runCycle(signal: AbortSignal, limit: number) {
    const outcomes = await connectFeeds(this.db, this.config.discovery, this.transport.feed, signal);
    for (let i = 0; i < limit && !signal.aborted; i++) {
      const outcome = await this.runOne(signal);
      if (outcome.state === 'idle') break;
      outcomes.push(outcome.state);
    }
    return { outcomes };
  }

  async runOne(signal = this.stop.signal, key?: string) {
    if (signal.aborted) return { state: 'idle' };
    if (!key) await this.jobs.housekeep();
    const job = await this.jobs.claim(key);
    if (!job) return { state: 'idle' };
    try {
      return job.kind === 'resolve' ? await this.resolve(job, signal) : await this.collect(job, signal);
    } catch (error) {
      if (signal.aborted) return { state: await this.jobs.pause(job) ? 'pending' : 'stale' };
      const temporary = error instanceof Deferred || error instanceof Fenced || signal.aborted;
      const state = temporary && job.failures < 2 ? 'retry' : 'failed';
      return { state: await this.jobs.finish(job, state) ? state : 'stale' };
    }
  }

  private async infer(job: Lease, step: string, purpose: Purpose, prompt: Prompt, signal: AbortSignal) {
    signal.throwIfAborted();
    if (!this.brain.canRun(purpose)) return undefined;
    const checkpoint = await this.jobs.reserve(job, step);
    if (checkpoint.replay) return checkpoint.result;
    const control = new AbortController();
    let done!: () => void;
    const active = { actor: job.actor, control, done: new Promise<void>(resolve => { done = resolve; }) };
    this.active = active;
    try {
      const answer = await this.brain.complete({
        userId: job.actor, requestId: checkpoint.id, purpose, ...prompt, authorize: () => this.jobs.authorized(job),
      }, AbortSignal.any([signal, control.signal, AbortSignal.timeout(8_000)]));
      await this.jobs.checkpoint(job, step, answer.structured);
      return answer.structured;
    } catch (error) {
      if (error instanceof AiFailure && error.unbilled && await this.jobs.authorized(job)) {
        const usage = await this.db('jarvis_token_usage').where({ request_id: checkpoint.id }).first('id');
        if (!usage) {
          await this.jobs.checkpoint(job, step, null, true);
          throw new Deferred(error.code);
        }
      }
      if (error instanceof Fenced || !await this.jobs.authorized(job)) throw new Fenced();
      // An admitted or ambiguous attempt stays reserved under its exact request ID.
      return undefined;
    } finally {
      if (this.active === active) this.active = undefined;
      done();
    }
  }

  private async resolve(job: Lease, signal: AbortSignal) {
    const label = job.label!;
    let existing = await exactTopic(this.db, label);
    const candidates = existing ? [] : await this.catalog.suggest(label);
    const lexical = candidates.filter(topic => corroboratedAlias(label, topic.name));
    if (lexical.length === 1) existing = lexical[0].id;
    if (!existing && candidates.length) {
      const result = resolution.safeParse(await this.infer(job, 'resolution', 'topic_resolution', resolvePrompt(label, candidates), signal));
      if (!result.success || result.data.decision === 'ambiguous' || result.data.decision === 'equivalent') {
        const ready = await this.jobs.finish(job, 'ambiguous', { choices: candidates.map(topic => topic.id) });
        return { state: ready ? 'ambiguous' : 'stale' };
      }
    }
    const id = await this.jobs.fenced(job, async (tx, row) => {
      signal.throwIfAborted();
      await tx.raw('select pg_advisory_xact_lock(4849158, 71)');
      const known = await exactTopic(tx, label);
      const selected = known ?? existing ?? await createTopic(tx, label);
      if (!known && existing) await tx('jarvis_topic_aliases').insert({
        normalized_alias: normalized(label), label, topic_id: selected, origin: 'verified',
      });
      const eligible = () => topicDemand(tx, job)
        .whereRaw(`(select count(*) from jarvis_watchlists occupied
          where occupied.user_id = w.user_id and occupied.enabled and occupied.topic_id is not null) < ?`,
        [this.config.interests.followLimit])
        .whereNotExists(tx('jarvis_watchlists as other').select(1).whereRaw('other.user_id = w.user_id')
          .where({ 'other.topic_id': selected, 'other.enabled': true }));
      const rows = await eligible().select<Subscription[]>('w.*').orderBy('w.created_at')
        .forUpdate('w').skipLocked().limit(100);
      for (const row of rows) {
        if (!await tx('jarvis_users').where({ id: row.user_id }).forUpdate().skipLocked().first('id')) continue;
        if (!await eligible().where('w.id', row.id).forShare('p').first('w.id')) continue;
        // Two equivalent private labels can arrive together. A conflict preserves the existing label and subscription.
        try {
          await tx.transaction(save => save('jarvis_watchlists').where({ id: row.id }).update({ topic_id: selected }));
        } catch (error) {
          if ((error as { code?: string }).code !== '23505') throw error;
        }
      }
      await ensureCoverage(tx, selected, job.actor);
      await markRadarDue(tx, selected);
      const now = new Date();
      const remaining = await eligible().first('w.id');
      const state = remaining ? 'pending' : 'complete';
      await tx('jarvis_topic_jobs').where({ key: job.key }).update({
        topic_id: selected, state, failures: 0, lease_token: null, lease_until: null, updated_at: now,
        next_at: remaining ? new Date(+now + 1000) : now,
        history: JSON.stringify([...row.history, { state, at: now.toISOString() }].slice(-12)),
      });
      return selected;
    });
    return { state: 'resolved', topicId: id };
  }

  private async expanded(job: Lease, topic: Topic, signal: AbortSignal) {
    if (topic.expansion_status !== 'pending') return topic;
    const input = await this.infer(job, 'expand:' + (topic.expansion_version + 1), 'topic_expansion', expandPrompt(topic.name), signal);
    const value = expansion.safeParse(input);
    return this.jobs.fenced(job, async tx => {
      signal.throwIfAborted();
      const [updated] = await tx('jarvis_topics').where({ id: topic.id }).update({
        description: !topic.master && value.success && value.data.description ? value.data.description : topic.description,
        keywords: [...new Set([...topic.keywords, ...(value.success ? value.data.keywords : [])])].slice(0, 12),
        facets: JSON.stringify(value.success ? [...new Set(value.data.facets)] : [topic.name]),
        language: value.success && value.data.language !== 'und' ? value.data.language : null,
        expansion_status: value.success ? 'expanded' : 'limited', expansion_version: topic.expansion_version + 1,
        expanded_at: new Date(), updated_at: new Date(),
      }).returning<Topic[]>('*');
      await markRadarDue(tx, topic.id);
      return updated;
    });
  }

  private async reuse(job: Lease, topic: Topic, signal: AbortSignal, allowAi = true) {
    const query = [...new Set(words([topic.name, ...topic.keywords, ...topic.facets].join(' '), 36))].join(' | ');
    if (!query) return;
    const normalizedTopics = [topic.name, ...topic.keywords, ...topic.facets].map(normalized);
    const sources = await this.db<Source>('jarvis_sources').where({ status: 'active' }).where(builder => {
      builder.whereExists(this.db('jarvis_topic_sources as m').select(1).whereRaw('m.source_id = jarvis_sources.id').where('m.topic_id', topic.id))
        .orWhereRaw("to_tsvector('simple', name || ' ' || description) @@ to_tsquery('simple', ?)", [query])
        .orWhereRaw('topics && ?::text[]', [normalizedTopics]).orWhereExists(this.db('jarvis_articles as a').select(1)
          .whereRaw('jarvis_sources.id = any(a.attribution_ids)').whereRaw(
            "to_tsvector('simple', normalize(lower(a.title || ' ' || a.excerpt), NFKC)) @@ to_tsquery('simple', ?)", [query],
          ).where('a.fetched_at', '>=', new Date(Date.now() - 14 * cooldownMs)));
    }).orderByRaw('exists (select 1 from jarvis_topic_sources m where m.source_id = jarvis_sources.id and m.topic_id = ?) desc', [topic.id])
      .orderBy('last_successful_poll_at', 'desc', 'last').orderBy('id').limit(18);
    let modelChecks = 0;
    for (const source of sources) {
      signal.throwIfAborted();
      const known = await this.db('jarvis_topic_sources').where({ topic_id: topic.id, source_id: source.id }).first('status');
      if (known?.status === 'rejected') continue;
      if (!known && await this.atSourceLimit(this.db, topic.id)) break;
      const samples = await this.db('jarvis_articles').whereRaw('attribution_ids @> array[?::uuid]', [source.id])
        .orderBy('fetched_at', 'desc').limit(3).select('title', 'excerpt');
      const content = [source.name, source.description, ...source.topics, ...samples.map(item => item.title + ' ' + item.excerpt.slice(0, 160))].join(' ');
      const match = sourceEvidence(content, topic);
      if (match.score >= 74) {
        await this.map(job, topic, source.id, match, 'reuse');
      } else if (known) {
        await this.jobs.fenced(job, async tx => {
          await tx('jarvis_topic_sources').where({ topic_id: topic.id, source_id: source.id })
            .whereRaw('not (array[?,?]::text[] && evidence)', [dedicatedFeed, curatedFeed]).update({
            facets: [], evidence: match.evidence, score: match.score, validated_at: new Date(), updated_at: new Date(),
          });
        });
      } else if (allowAi && match.score >= 58 && modelChecks++ < 1) {
        const result = sourceDecision.safeParse(await this.infer(job, 'relevance:' + source.id + ':' + topic.expansion_version,
          'topic_source_relevance', relevancePrompt(source, topic.name, match.evidence), signal));
        if (result.success && result.data.relevant) await this.map(job, topic, source.id, { ...match, score: 70 }, 'reuse');
      }
    }
  }

  private async coverage(topic: Topic, db = this.db) {
    return assessCoverage(topic.facets, await freshMappings(db, topic.id).select('m.facets'));
  }

  private async map(job: Lease, topic: Topic, sourceId: string, evidence: Evidence, origin: 'reuse' | 'discovery') {
    await this.jobs.fenced(job, tx => this.saveMapping(tx, topic, sourceId, evidence, origin));
  }

  private async atSourceLimit(db: Knex, topicId: string) {
    const count = await db('jarvis_topic_sources').where({ topic_id: topicId, status: 'active' }).count('* as total').first();
    return Number(count?.total) >= this.config.topics.sourceLimit;
  }

  private async saveMapping(tx: Knex.Transaction, topic: Topic, sourceId: string, evidence: Evidence, origin: 'reuse' | 'discovery' | 'operator') {
    const valid = await tx('jarvis_sources').where({ id: sourceId, status: 'active' }).first('id');
    if (!valid) return;
    const mapped = await tx('jarvis_topic_sources').where({ topic_id: topic.id, source_id: sourceId }).first('source_id');
    if (!mapped && origin !== 'operator' && await this.atSourceLimit(tx, topic.id)) return;
    await tx('jarvis_topic_sources').insert({
      topic_id: topic.id, source_id: sourceId, status: 'active', score: evidence.score,
      facets: evidence.facets, evidence: evidence.evidence, origin, validated_at: new Date(), updated_at: new Date(),
    }).onConflict(['topic_id', 'source_id']).merge(['score', 'facets', 'evidence', 'validated_at', 'updated_at'])
      .whereRaw('not (array[?,?]::text[] && jarvis_topic_sources.evidence)', [dedicatedFeed, curatedFeed]);
    await markRadarDue(tx, topic.id);
  }

  private async search(job: Lease, topic: Topic, facet: string, signal: AbortSignal) {
    signal.throwIfAborted();
    const provider = this.transport.search;
    if (!provider) return [];
    const step = 'search:' + fingerprint([topic.expansion_version, facet]);
    const record = await this.jobs.reserve(job, step, provider.kind);
    if (record.replay) return Array.isArray(record.result) ? record.result as string[] : [];
    const account = () => this.db('jarvis_web_search_usage').where({ request_id: record.id, status: 'reserved' });
    try {
      if (!await this.jobs.authorized(job)) throw new Fenced();
      const query = [topic.name, normalized(topic.name) === normalized(facet) ? '' : facet, 'rss atom feed'].filter(Boolean).join(' ');
      const seen = await provider.search(query, AbortSignal.any([signal, AbortSignal.timeout(8_000)]));
      const urls = [...new Set(seen.flatMap(url => searchCandidate(url)?.url.href ?? []))].slice(0, 5);
      await account().update({ status: 'complete', finished_at: new Date() });
      await this.jobs.checkpoint(job, step, urls);
      return urls;
    } catch (error) {
      await account().update({ status: 'unknown', finished_at: new Date() });
      if (error instanceof Fenced) throw error;
      throw new Deferred('SEARCH_FAILED');
    }
  }

  private async inspect(job: Lease, input: string, signal: AbortSignal): Promise<ValidatedSource | undefined> {
    const item = searchCandidate(input);
    if (!item) return undefined;
    const read = async <T>(url: string, request: (scope: AbortSignal) => Promise<T>) => {
      signal.throwIfAborted();
      await this.jobs.acquireHost(job, url);
      if (!await this.jobs.authorized(job)) throw new Fenced();
      try { return await request(AbortSignal.any([signal, AbortSignal.timeout(this.config.discovery.timeoutMs)])); }
      finally {
        await delay(this.config.discovery.hostGapMs, undefined, { signal }).catch(() => {});
        if (!signal.aborted) await this.jobs.releaseHost(job, url);
      }
    };
    if (item.direct) return read(item.url.href, scope =>
      validateSource(this.config.discovery, this.transport.feed, sourceSpec.parse({ endpoint: item.url.href }), scope));
    const home = await read(item.url.href, scope => this.transport.publisher.publisherHome(item.url.href, scope));
    for (const candidate of advertisedFeeds(home.html, home.url).slice(0, 2)) {
      if (await this.db('jarvis_sources').where({ endpoint_url: candidate }).first('id')) continue;
      try { return await read(candidate, scope => validateSource(this.config.discovery, this.transport.feed, sourceSpec.parse({ endpoint: candidate }), scope)); }
      catch (error) { if (error instanceof Deferred || error instanceof Fenced) throw error; }
    }
    return undefined;
  }

  private async collect(job: Lease, signal: AbortSignal) {
    const found = await this.db<Topic>('jarvis_topics').where({ id: job.topic_id! }).first();
    if (!found) throw new Fenced();
    if (job.localOnly) {
      await this.reuse(job, found, signal, false);
      const { state: coverage } = await this.coverage(found);
      const state = coverage === 'covered' ? 'complete' : 'unavailable';
      return { state: await this.jobs.finish(job, state, { coverage }) ? state : 'stale', coverage };
    }
    if (found.expansion_status === 'pending' && (await this.coverage(found)).state !== 'covered') await this.reuse(job, found, signal, false);
    if ((await this.coverage(found)).state === 'covered') {
      const complete = await this.jobs.finish(job, 'complete', { coverage: 'covered' });
      return { state: complete ? 'complete' : 'stale', coverage: 'covered' };
    }
    const topic = await this.expanded(job, found, signal);
    await this.reuse(job, topic, signal);
    let coverage = await this.coverage(topic);
    const pending: Review[] = [...job.review];
    const attempted = new Set<string>(pending.map(item => item.endpoint));
    let postponed = false;
    for (const facet of coverage.missing.slice(0, this.config.topics.queries)) {
      if (!this.transport.search || await this.atSourceLimit(this.db, topic.id)) break;
      if (!coverage.missing.includes(facet)) continue;
      for (const url of await this.search(job, topic, facet, signal)) {
        if (attempted.has(url) || attempted.size >= 10) continue;
        attempted.add(url);
        try {
          signal.throwIfAborted();
          const step = 'feed:' + fingerprint([topic.expansion_version, url]);
          const checkpoint = await this.jobs.reserve(job, step);
          if (checkpoint.replay && checkpoint.result === true) continue;
          const candidate = await this.db<Source>('jarvis_sources').where({ endpoint_url: url }).first('id');
          // Existing sources were assessed by reuse. Active or disabled, do not fetch them here.
          const value = candidate ? undefined : await this.inspect(job, url, signal);
          signal.throwIfAborted();
          if (value) {
            const evidence = this.feedEvidence(value, topic);
            if (evidence.score >= 74) {
              if (this.config.topics.trusted.includes(value.record.endpoint_host)) {
                await this.jobs.fenced(job, async tx => {
                  signal.throwIfAborted();
                  if (await this.atSourceLimit(tx, topic.id)) return;
                  const source = await this.register(tx, value);
                  if (source?.status === 'active') await this.saveMapping(tx, topic, source.id, evidence, 'discovery');
                });
              } else if (!pending.some(item => item.endpoint === value.record.endpoint_url) && pending.length < 8) {
                pending.push({ endpoint: value.record.endpoint_url, name: value.record.name, evidence: evidence.evidence });
                await this.jobs.fenced(job, tx => tx('jarvis_topic_jobs').where({ key: job.key }).update({ review: JSON.stringify(pending) }));
              }
            }
          }
          await this.jobs.checkpoint(job, step, true);
          coverage = await this.coverage(topic);
          if (coverage.sources >= this.config.topics.sourceLimit || !coverage.missing.includes(facet)) break;
        } catch (error) {
          if (error instanceof Fenced || signal.aborted) throw error;
          if (error instanceof Deferred) postponed = true;
        }
      }
    }
    const state = pending.length && coverage.state !== 'covered' ? 'review' : coverage.state === 'covered' ? 'complete'
      : postponed && job.failures < 2 ? 'retry' : this.transport.search ? 'complete' : 'unavailable';
    signal.throwIfAborted();
    if (!await this.jobs.authorized(job)) throw new Fenced();
    return { state: await this.jobs.finish(job, state, { coverage: coverage.state, review: pending }) ? state : 'stale',
      coverage: coverage.state, sources: coverage.sources };
  }

  private feedEvidence(value: ValidatedSource, topic: Topic) {
    return sourceEvidence([value.record.name, value.record.description, ...value.record.topics,
      ...value.feed.items.slice(0, 4).map(item => item.title + ' ' + item.excerpt.slice(0, 160))].join(' '), topic);
  }

  private async register(tx: Knex.Transaction, value: ValidatedSource) {
    const { endpoint_host, connector, external_id, endpoint_url } = value.record;
    // Match durable feed-level IDs only at the same publisher. Many RSS feeds publish no identifier.
    if (external_id && /^(?:https:\/\/|urn:|tag:)/i.test(external_id)) {
      await tx.raw('select pg_advisory_xact_lock(hashtext(?), 73)', [endpoint_host]);
      const duplicate = await tx<Source>('jarvis_sources').where({ endpoint_host, connector, external_id })
        .orderBy('created_at').orderBy('id').first();
      if (duplicate) return duplicate;
    }
    return await saveValidatedSource(tx, value, 'automatic') ?? await tx<Source>('jarvis_sources').where({ endpoint_url }).first();
  }

  async approve(id: string, endpoint: string, signal: AbortSignal) {
    const topic = await this.db<Topic>('jarvis_topics').where({ id }).first();
    const key = 'topic:' + id;
    const job = await this.db('jarvis_topic_jobs').where({ key }).first('review');
    if (!topic || !job?.review.some((item: Review) => item.endpoint === endpoint)) throw new Error('Unknown pending source.');
    const current = await this.db<Source>('jarvis_sources').where({ endpoint_url: endpoint }).first();
    if (current?.status === 'disabled') throw new Error('This source is disabled.');
    const lease = await this.jobs.claim(key, true);
    if (!lease || !lease.review.some(item => item.endpoint === endpoint)) throw new Error('Source review is no longer eligible.');
    try {
      await this.jobs.acquireHost(lease, endpoint);
      if (!await this.jobs.authorized(lease)) throw new Fenced();
      const value = await validateSource(this.config.discovery, this.transport.feed, sourceSpec.parse({ endpoint }),
        AbortSignal.any([signal, AbortSignal.timeout(this.config.discovery.timeoutMs)]));
      const evidence = this.feedEvidence(value, topic);
      if (evidence.score < 74) throw new Error('Source is no longer relevant.');
      const result = await this.jobs.fenced(lease, async (tx, row) => {
        const source = await this.register(tx, value);
        if (!source || source.status === 'disabled') throw new Error('This source is unavailable.');
        await this.saveMapping(tx, topic, source.id, evidence, 'operator');
        return { coverage: await this.coverage(topic, tx), pending: row.review.filter(item => item.endpoint !== endpoint) };
      });
      const state = result.pending.length && result.coverage.state !== 'covered' ? 'review' : 'complete';
      await this.jobs.finish(lease, state, { review: result.pending, coverage: result.coverage.state });
      return { state: result.coverage.state };
    } catch (error) {
      await this.jobs.finish(lease, 'review');
      throw error;
    }
  }
}

export async function reexpandTopic(db: Knex, id: string) {
  return db.transaction(async tx => {
    const job = await tx('jarvis_topic_jobs').where({ topic_id: id, kind: 'coverage' }).forUpdate().first();
    if (!job || job.lease_token || Date.now() - +job.updated_at < cooldownMs) return false;
    await tx('jarvis_topics').where({ id }).update({ expansion_status: 'pending' });
    await tx('jarvis_topic_jobs').where({ key: job.key }).update({
      revision: tx.raw('gen_random_uuid()'), state: 'pending', next_at: new Date(), failures: 0, checkpoints: '{}', review: '[]', updated_at: new Date(),
    });
    return true;
  });
}
