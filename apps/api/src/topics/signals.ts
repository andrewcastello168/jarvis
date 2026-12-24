import type { Knex } from 'knex';
import { articleQuery, matching, shortlist } from '../radar/candidates.js';
import type { Signal, Watchlist } from '../radar/types.js';
import { curatedFeed, dedicatedFeed, type Topic } from './types.js';

export async function subscriptionSignals(db: Knex, rows: Pick<Watchlist, 'topic_id' | 'source_id' | 'topic' | 'priority'>[]): Promise<Signal[]> {
  const ids = [...new Set(rows.flatMap(row => row.topic_id ?? []))];
  const topics = ids.length ? await db<Topic>('jarvis_topics').whereIn('id', ids).select('id', 'name', 'keywords') : [];
  const aliases = ids.length ? await db('jarvis_topic_aliases').whereIn('topic_id', ids)
    .orderBy('normalized_alias').select('topic_id', 'label') : [];
  const maps = ids.length ? await db('jarvis_topic_sources as m').join('jarvis_sources as s', 's.id', 'm.source_id')
    .whereIn('m.topic_id', ids).where({ 'm.status': 'active', 's.status': 'active' })
    .orderBy('m.source_id').select('m.topic_id', 'm.source_id', 'm.origin', 'm.evidence') : [];
  return rows.flatMap((row): Signal[] => {
    if (row.source_id) return [{ kind: 'source', text: '', sourceId: row.source_id, priority: row.priority }];
    const topic = topics.find(item => item.id === row.topic_id);
    if (!topic) return [{ kind: 'watchlist', text: row.topic!, priority: row.priority }];
    const linked = maps.filter(map => map.topic_id === topic.id);
    const sources = linked.map(map => map.source_id as string);
    const dedicated = linked.filter(map =>
      (map.origin === 'operator' && map.evidence.includes(dedicatedFeed)) ||
      (map.origin === 'discovery' && map.evidence.includes(curatedFeed)));
    const direct = [...new Set([row.topic!, topic.name, ...aliases.filter(alias => alias.topic_id === topic.id).map(alias => alias.label as string)])];
    return [
      ...dedicated.map(map => ({ kind: 'watchlist' as const, text: '', sourceId: map.source_id as string, priority: row.priority })),
      ...direct.map(text => ({ kind: 'watchlist' as const, text, priority: row.priority, mappedSourceIds: sources })),
      ...topic.keywords.slice(0, 8).map(text => ({ kind: 'related_topic' as const, text, priority: Math.min(row.priority, 3) })),
    ];
  });
}

type ArticleSubscription = Pick<Watchlist, 'topic_id' | 'source_id' | 'topic' | 'priority'>;

function recentSubscriptionArticles(db: Knex, signals: Signal[]) {
  return articleQuery(db, signals).whereRaw('coalesce(published_at, fetched_at) <= now()').orderByRaw('coalesce(published_at, fetched_at) desc').orderBy('id').limit(600);
}

export async function subscriptionArticles(db: Knex, row: ArticleSubscription, strict = false) {
  const signals = await subscriptionSignals(db, [row]);
  const recent = await recentSubscriptionArticles(db, signals);
  return recent.filter(item => signals.some(signal => (!strict || signal.kind !== 'related_topic') && matching(signal, item) === 'exact'));
}

export async function hasSubscriptionArticles(db: Knex, row: ArticleSubscription, strict = false) {
  const signals = await subscriptionSignals(db, [row]);
  const recent = await recentSubscriptionArticles(db, signals).select('title', 'excerpt', 'topics', 'attribution_ids');
  return recent.some(item => signals.some(signal => (!strict || signal.kind !== 'related_topic') && matching(signal, item) === 'exact'));
}

// Read already collected articles between scheduled rankings, including the
// first Radar visit. No provider, polling, discovery or ranking lease is needed.
export async function channelMatches(db: Knex, owner: string, now: Date, count: number) {
  const watches = await db('jarvis_watchlists as w').join('jarvis_profiles as p', 'p.user_id', 'w.user_id')
    .join('jarvis_preferences as f', 'f.user_id', 'w.user_id')
    .where({ 'w.user_id': owner, 'w.enabled': true }).whereNotNull('p.onboarded_at')
    .whereRaw("to_jsonb(p)->>'channel_model' = 'true' and f.privacy->'personalization' is distinct from 'false'::jsonb")
    .whereNotNull('w.topic_id').select<Watchlist[]>('w.*');
  if (!watches.length) return [];
  const signals = (await subscriptionSignals(db, watches)).filter(signal => signal.kind === 'watchlist');
  const articles = await articleQuery(db, signals, now).whereRaw('coalesce(published_at, fetched_at) <= ?', [now])
    .whereNotExists(db('jarvis_feedback as b').where({ 'b.user_id': owner })
      .whereRaw('b.article_id = jarvis_articles.id').where(q => q.whereNotNull('b.dismissed_at').orWhere('b.vote', -1)))
    .orderByRaw('coalesce(published_at, fetched_at) desc').orderBy('id').limit(600);
  return shortlist(articles, signals, { count, channels: true, explore: false, votes: new Map(), dismissed: new Set() })
    .map(({ article, score, reasons, type }) => ({ ...article, score, explanation: reasons[0], recommendation_type: type,
      method: 'heuristic' as const, seen_at: null }));
}
