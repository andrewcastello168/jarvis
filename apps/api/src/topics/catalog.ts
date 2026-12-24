import { Inject, Injectable } from '@nestjs/common';
import type { Knex } from 'knex';
import { CONFIG, DB, type Config } from '../config.js';
import { ApiError } from '../http.js';
import { normalized, words } from '../radar/candidates.js';
import { hasSubscriptionArticles } from './signals.js';
import { cooldownMs, coverageKey, publicPhrase, resolutionKey, type Job, type Subscription, type Topic } from './types.js';

const missing = () => new ApiError(404, 'NOT_FOUND', 'This watchlist item is unavailable.');
const duplicate = () => new ApiError(409, 'ALREADY_FOLLOWING', 'You already follow that public topic.');
export const consentSql = "p.privacy->'sourceDiscoveryConsent' = 'true'::jsonb";

// A public channel can reuse local source evidence without sharing any label
// with AI/search. Legacy private watchlists and explicit opt-outs do not qualify.
export const localCoverageSql = `p.privacy->'sourceDiscoveryConsent' is null and exists
  (select 1 from jarvis_profiles cp where cp.user_id=w.user_id and to_jsonb(cp)->>'channel_model'='true')`;
export function topicDemand(db: Knex, job: Pick<Job, 'kind' | 'key' | 'topic_id'>, local = false) {
  const demand = db('jarvis_watchlists as w').join('jarvis_preferences as p', 'p.user_id', 'w.user_id')
    .join('jarvis_users as u', 'u.id', 'w.user_id').where('u.status', 'active').where('w.enabled', true).whereRaw(local && job.kind === 'coverage' ? localCoverageSql : consentSql)
    .whereNotNull('w.discovery_key');
  return job.kind === 'resolve' ? demand.where('w.discovery_key', job.key.slice('resolve:'.length)).whereNull('w.topic_id')
    .whereNotExists(db('jarvis_profiles as pr').select(1)
      .whereRaw("pr.user_id = w.user_id and to_jsonb(pr)->>'channel_model' = 'true'"))
    : demand.where('w.topic_id', job.topic_id);
}

// Call after locking the owner. Existing subscribers above a lowered limit keep their topics.
export async function requireFollowSlot(db: Knex, owner: string, limit: number) {
  const row = await db('jarvis_watchlists').where({ user_id: owner, enabled: true }).whereNotNull('topic_id')
    .count('* as total').first();
  if (Number(row?.total) >= limit) throw new ApiError(409, 'INTEREST_LIMIT',
    `You can follow up to ${limit} topics. Unfollow one to add another.`);
}

export async function exactTopic(db: Knex, label: string): Promise<string | null> {
  const row = await db('jarvis_topic_aliases').where({ normalized_alias: normalized(label) }).first('topic_id');
  return row?.topic_id ?? null;
}

export async function createTopic(tx: Knex.Transaction, label: string) {
  await tx.raw('select pg_advisory_xact_lock(4849158, 71)');
  const existing = await exactTopic(tx, label);
  if (existing) return existing;
  const [topic] = await tx<Topic>('jarvis_topics').insert({ name: label, normalized_name: normalized(label) }).returning('id');
  await tx('jarvis_topic_aliases').insert({ normalized_alias: normalized(label), label, topic_id: topic.id, origin: 'canonical' });
  return topic.id;
}

export async function ensureCoverage(db: Knex, id: string, actor: string | null, newTopicLabel?: string) {
  await db('jarvis_topic_jobs').insert({ key: coverageKey(id), kind: 'coverage', topic_id: id, requested_by: actor, label: newTopicLabel })
    .onConflict('key').ignore();
}

export function freshMappings(db: Knex, topicId: string) {
  return db('jarvis_topic_sources as m').join('jarvis_sources as s', 's.id', 'm.source_id')
    .where({ 'm.topic_id': topicId, 'm.status': 'active', 's.status': 'active' })
    .where('s.consecutive_failures', '<', 3)
    .where(builder => builder.whereNull('s.last_successful_poll_at')
      .orWhere('s.last_successful_poll_at', '>=', new Date(Date.now() - 30 * cooldownMs)));
}

export function assessCoverage(facets: string[], rows: { facets: string[] }[]) {
  const seen = new Set(rows.flatMap(row => row.facets));
  const missing = facets.filter(facet => !seen.has(facet));
  const state = !missing.length && rows.length ? 'covered' : rows.length ? 'partial' : 'missing';
  return { sources: rows.length, missing, state };
}

@Injectable()
export class TopicCatalog {
  constructor(@Inject(DB) private readonly db: Knex, @Inject(CONFIG) private readonly config: Config) {}

  async suggest(query: string) {
    const terms = words(query, 8);
    if (!terms.length) return [];
    const key = normalized(query);
    const contains = '%' + key.replace(/[\\%_]/g, '\\$&') + '%';
    // A consonant signature can surface transliterations for review. It never proves equivalence.
    const signature = /^[a-z]{6,30}$/.test(key) ? key.replaceAll('ph', 'f').replace(/[aeiouy]/g, '') : '';
    const hits = await this.db('jarvis_topic_aliases as a').join('jarvis_topics as t', 't.id', 'a.topic_id')
      .where(builder => {
        builder.whereILike('a.normalized_alias', contains)
          .orWhereRaw("to_tsvector('simple', a.normalized_alias) @@ to_tsquery('simple', ?)", [terms.join(' | ')]);
        if (signature.length >= 5) builder.orWhereRaw(
          "a.normalized_alias ~ '^[a-z]{6,30}$' and translate(replace(a.normalized_alias, 'ph', 'f'), 'aeiouy', '') = ?", [signature],
        );
      })
      .select('t.id', 't.name', 't.description').orderByRaw('a.normalized_alias = ? desc', [key])
      .orderBy('t.name').limit(16);
    return [...new Map(hits.map(topic => [topic.id, topic])).values()].slice(0, 6) as Pick<Topic, 'id' | 'name' | 'description'>[];
  }

  async suggestForProfile(owner: string, fields: string[]) {
    const prefs = await this.db('jarvis_preferences').where({ user_id: owner }).first('privacy');
    const terms = [...new Set(fields.flatMap(value => words(value, 6)))]
      .filter(term => !['improve', 'skills', 'build', 'stay', 'informed', 'personal', 'work', 'learn', 'career',
        'advance', 'make', 'more', 'help', 'something', 'productive'].includes(term)).slice(0, 24);
    if (prefs?.privacy?.personalization === false || !terms.length) return [];
    const query = terms.join(' | ');
    return this.db('jarvis_topics as t').leftJoin('jarvis_topic_aliases as a', 'a.topic_id', 't.id')
      .whereRaw("to_tsvector('simple', a.normalized_alias) @@ to_tsquery('simple', ?)", [query])
      .select('t.id', 't.name', 't.description').groupBy('t.id')
      .orderByRaw("max(ts_rank(to_tsvector('simple', a.normalized_alias), to_tsquery('simple', ?))) desc", [query])
      .orderBy('t.name').limit(6);
  }

  private async permittedLabel(db: Knex, userId: string, raw: string) {
    const label = publicPhrase(raw);
    if (!label) return null;
    const [identity, privateTitles] = await Promise.all([
      db('jarvis_users as u').leftJoin('jarvis_profiles as p', 'p.user_id', 'u.id').where('u.id', userId)
        .first('u.email', 'p.display_name', 'p.occupation'),
      db('jarvis_projects').where({ user_id: userId }).limit(200).pluck('title'),
    ]);
    const own = [identity?.email?.split('@')[0], identity?.display_name, identity?.occupation, ...privateTitles].filter(Boolean) as string[];
    const key = normalized(label);
    if (own.some(value => normalized(value) === key)) return null;
    return label;
  }

  async nominate(owner: string, id: string, publicLabel: string, choice?: string) {
    return this.db.transaction(async tx => {
      await tx('jarvis_users').where({ id: owner }).forUpdate().first('id');
      const channels = await tx('jarvis_profiles as pr').where('pr.user_id', owner)
        .whereRaw("to_jsonb(pr)->>'channel_model' = 'true'").first('pr.user_id');
      if (channels) throw new ApiError(409, 'CHANNEL_FLOW', 'Find and follow public topics from Radar Explore.');
      const mine = tx<Subscription>('jarvis_watchlists').where({ id, user_id: owner });
      const current = await mine.clone().forUpdate().first();
      if (!current?.topic || !current.enabled || current.source_id) throw missing();
      const consent = await tx('jarvis_preferences as p').where('p.user_id', owner).whereRaw(consentSql).first('p.user_id');
      if (!consent) throw new ApiError(409, 'DISCOVERY_CONSENT', 'Enable source discovery in Privacy before requesting sources.');
      if (!await this.permittedLabel(tx, owner, current.topic) || normalized(publicLabel) !== current.normalized_topic) {
        throw new ApiError(400, 'LOCAL_TOPIC', 'Keep this label private or choose a different public topic.');
      }
      const label = await this.permittedLabel(tx, owner, publicLabel);
      if (!label) throw new ApiError(400, 'LOCAL_TOPIC', 'Keep this label private or choose a different public topic.');
      const key = resolutionKey(label);
      const request = await tx<Job>('jarvis_topic_jobs').where({ key }).first();
      if (choice && (!request || request.state !== 'ambiguous' || !request.choices.includes(choice))) throw missing();
      const topicId = choice ?? await exactTopic(tx, label) ?? (request?.state === 'complete' ? request.topic_id : null);
      if (topicId) {
        const other = await tx<Subscription>('jarvis_watchlists').where({ user_id: owner, enabled: true, topic_id: topicId }).whereNot({ id }).first('id');
        if (other) throw duplicate();
        if (!current.topic_id) await requireFollowSlot(tx, owner, this.config.interests.followLimit);
        await mine.update({ topic_id: topicId, discovery_key: normalized(label) });
        const topic = await tx<Topic>('jarvis_topics').where({ id: topicId }).first();
        const covered = topic && assessCoverage(topic.facets, await freshMappings(tx, topicId).select('m.facets')).state === 'covered';
        if (!covered) {
          await ensureCoverage(tx, topicId, owner);
          await tx('jarvis_topic_jobs').where({ key: coverageKey(topicId) }).whereIn('state', ['complete', 'failed', 'unavailable'])
            .where('updated_at', '<', new Date(Date.now() - cooldownMs))
            .update({ state: 'pending', next_at: new Date(), failures: 0 });
        }
        return { key: covered ? null : coverageKey(topicId), topicId };
      }
      if (!request) {
        const count = await tx('jarvis_topic_jobs').where({ requested_by: owner, kind: 'resolve' }).count<{ count: string }[]>('* as count').first();
        if (Number(count?.count) >= this.config.topics.newLimit) throw new ApiError(409, 'TOPIC_LIMIT', 'Your public topic request limit has been reached.');
      }
      await tx('jarvis_topic_jobs').insert({ key, kind: 'resolve', label, requested_by: owner }).onConflict('key').ignore();
      await mine.update({ discovery_key: normalized(label) });
      return { key, topicId: null };
    });
  }

  async details(owner: string, id: string) {
    const watch = await this.db<Subscription>('jarvis_watchlists').where({ id, user_id: owner }).first();
    if (!watch || watch.source_id) throw missing();
    const topic = watch.topic_id ? await this.db<Topic>('jarvis_topics').where({ id: watch.topic_id }).first() : undefined;
    const key = topic ? coverageKey(topic.id) : watch.discovery_key ? resolutionKey(watch.discovery_key) : null;
    const job = key ? await this.db<Job>('jarvis_topic_jobs').where({ key }).first() : undefined;
    const options = job?.choices?.length ? await this.db<Topic>('jarvis_topics').whereIn('id', job.choices).select('id', 'name') : [];
    const sources = topic ? await freshMappings(this.db, topic.id).orderBy('s.name')
      .select('s.name', 'm.facets', 'm.origin').limit(12) : [];
    const ready = !!topic && await hasSubscriptionArticles(this.db, watch);
    const consent = await this.db('jarvis_preferences as p').where('p.user_id', owner).whereRaw(consentSql).first('p.user_id');
    const coverageMeasured = sources.length > 0 || !!job && job.coverage !== 'unknown';
    return {
      state: !watch.discovery_key ? topic ? 'linked' : 'local' : !consent ? 'consent_off'
        : job?.state === 'complete' && !topic ? 'already_followed' : job?.state ?? (topic ? 'linked' : 'pending'),
      coverage: topic && coverageMeasured ? assessCoverage(topic.facets, sources).state : 'unknown',
      topicName: topic?.name ?? null,
      facets: topic?.facets ?? [], sources, options, ready, pendingReviews: job?.review?.length ?? 0,
      schedulerEnabled: this.config.topics.enabled || !!this.config.cronSecret,
    };
  }

  async addAlias(topicId: string, label: string) {
    if (!publicPhrase(label)) throw new Error('Use an eligible public alias.');
    return this.db.transaction(async tx => {
      await tx.raw('select pg_advisory_xact_lock(4849158, 71)');
      const existing = await exactTopic(tx, label);
      if (existing && existing !== topicId) throw duplicate();
      if (!existing) await tx('jarvis_topic_aliases').insert({ normalized_alias: normalized(label), label, topic_id: topicId, origin: 'operator' });
      await markRadarDue(tx, topicId);
    });
  }
}

export async function markRadarDue(db: Knex, topicId: string) {
  await db.raw(`
    insert into jarvis_radar_state (user_id)
    select distinct user_id from jarvis_watchlists where enabled and topic_id = ?
    on conflict (user_id) do update set revision = gen_random_uuid(), next_run_at = clock_timestamp()
  `, [topicId]);
}
