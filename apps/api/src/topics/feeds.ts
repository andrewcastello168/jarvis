import type { Knex } from 'knex';
import type { DiscoveryConfig } from '../discovery/config.js';
import { DiscoveryPoller } from '../discovery/poller.js';
import { saveValidatedSource, sourceSpec, validateSource } from '../discovery/registry.js';
import type { FeedTransport } from '../discovery/types.js';
import { recentMs } from '../radar/types.js';
import { consentSql, localCoverageSql, markRadarDue } from './catalog.js';
import { curatedFeed } from './types.js';

// Ordered by preference. Only fixed public URLs, never user-supplied search terms.
export const publisherFeeds = [
  ['Artificial Intelligence', 'TechCrunch · AI', 'https://techcrunch.com/category/artificial-intelligence/feed/'],
  ['Cloud Computing', 'AWS · What’s New', 'https://aws.amazon.com/about-aws/whats-new/recent/feed/'],
  ['Software Engineering', 'GitHub · Engineering', 'https://github.blog/engineering/feed/'],
  ['Technology', 'BBC · Technology', 'https://feeds.bbci.co.uk/news/technology/rss.xml'],
  ['Artificial Intelligence', 'OpenAI · News', 'https://openai.com/news/rss.xml'],
  ['Cloud Computing', 'AWS · News Blog', 'https://aws.amazon.com/blogs/aws/feed/'],
  ['Software Engineering', 'InfoQ', 'https://www.infoq.com/feed/'],
  ['Technology', 'Ars Technica', 'https://feeds.arstechnica.com/arstechnica/index'],
] as const;

// No mapping at all: don't replace a paused source, rejected link or operator choice.
// Recheck demand after network I/O, including when a prior search job is terminal.
function uncovered(db: Knex) {
  return db('jarvis_topics as t')
    .whereIn('t.name', publisherFeeds.map(([topic]) => topic))
    .whereRaw("to_jsonb(t)->>'master' = 'true' and to_jsonb(t)->>'paused' is distinct from 'true'")
    .whereNotExists(db('jarvis_topic_sources as m').whereRaw('m.topic_id = t.id'))
    .whereExists(db('jarvis_watchlists as w')
      .join('jarvis_preferences as p', 'p.user_id', 'w.user_id')
      .join('jarvis_users as u', 'u.id', 'w.user_id')
      .whereRaw('w.topic_id = t.id').where('u.status', 'active')
      .where('w.enabled', true).whereNotNull('w.discovery_key')
      .whereRaw(`(${consentSql} or (${localCoverageSql}))`));
}

export async function connectFeeds(db: Knex, config: DiscoveryConfig, transport: FeedTransport, stop: AbortSignal) {
  const topics = await uncovered(db).select<{id: string; name: string}[]>('t.id', 't.name');
  const poller = new DiscoveryPoller(db, config, transport);
  const signal = AbortSignal.any([stop, AbortSignal.timeout(14000)]);
  const outcomes: string[] = [];

  async function connect(topic: typeof topics[number]) {
    for (const [channel, name, endpoint] of publisherFeeds) {
      if (topic.name !== channel) continue;
      signal.throwIfAborted();
      const existing = await db('jarvis_sources').where({ endpoint_url: endpoint }).first();
      if (existing?.status === 'disabled') return 'paused';
      const started = new Date();
      const validated = existing ? null : await validateSource(config, transport,
        sourceSpec.parse({ name, endpoint }), signal).catch(() => null);
      if (!existing && !validated) continue;
      // Avoid assigning a dead archive as the channel's only feed.
      if (validated && !validated.feed.items.some(({ publishedAt }) => !publishedAt ||
        (+publishedAt <= Date.now() && +publishedAt >= Date.now() - recentMs))) continue;
      return db.transaction(async tx => {
        signal.throwIfAborted();
        if (!await uncovered(tx).where({ 't.id': topic.id, 't.name': channel }).forUpdate().first('t.id')) return 'skipped';
        const created = validated && await saveValidatedSource(tx, validated, 'automatic');
        const source = created || await tx('jarvis_sources')
          .where({ endpoint_url: validated?.record.endpoint_url ?? endpoint }).forUpdate().first();
        if (!source || source.status !== 'active') return 'paused';
        if (created && validated) await poller.importNewSource(tx, created, validated, started);
        await tx('jarvis_topic_sources').insert({
          topic_id: topic.id, source_id: source.id, score: 100, facets: [],
          evidence: [curatedFeed], validated_at: new Date(), origin: 'discovery',
        }).onConflict(['topic_id', 'source_id']).ignore();
        await markRadarDue(tx, topic.id);
        signal.throwIfAborted();
        return 'connected';
      });
    }
    return 'failed';
  }

  // Share the existing Source discovery lease and leave time for ordinary topic jobs.
  async function consume() {
    for (let topic = topics.shift(); topic; topic = topics.shift()) {
      outcomes.push(await connect(topic).catch(() => signal.aborted ? 'interrupted' : 'failed'));
    }
  }
  await Promise.all(Array.from({ length: Math.min(topics.length, config.concurrency) }, consume));
  return outcomes;
}
