import type { Knex } from 'knex';
import type { Signal, Watchlist } from '../radar/types';
import type { Topic } from './types';

export async function subscriptionSignals(db: Knex, rows: Watchlist[]): Promise<Signal[]> {
  const ids = [...new Set(rows.flatMap(row => row.topic_id ?? []))];
  const [topics, aliases, maps] = ids.length ? await Promise.all([
    db<Topic>('jarvis_topics').whereIn('id', ids).select('id', 'name', 'keywords'),
    db('jarvis_topic_aliases').whereIn('topic_id', ids).orderBy('normalized_alias').limit(120).select('topic_id', 'label'),
    db('jarvis_topic_sources as m').join('jarvis_sources as s', 's.id', 'm.source_id').whereIn('m.topic_id', ids)
      .where({ 'm.status': 'active', 's.status': 'active' }).orderBy('m.source_id').select('m.topic_id', 'm.source_id'),
  ]) : [[], [], []];
  return rows.flatMap((row): Signal[] => {
    if (row.source_id) return [{ kind: 'source', text: '', sourceId: row.source_id, priority: row.priority }];
    const topic = topics.find(item => item.id === row.topic_id);
    if (!topic) return [{ kind: 'watchlist', text: row.topic!, priority: row.priority }];
    const sources = maps.filter(map => map.topic_id === topic.id).map(map => map.source_id as string);
    const direct = [...new Set([row.topic!, topic.name, ...aliases.filter(alias => alias.topic_id === topic.id).map(alias => alias.label as string)])].slice(0, 8);
    return [
      ...direct.map(text => ({ kind: 'watchlist' as const, text, priority: row.priority, mappedSourceIds: sources })),
      ...topic.keywords.slice(0, 8).map(text => ({ kind: 'related_topic' as const, text, priority: Math.min(row.priority, 3) })),
    ];
  });
}
