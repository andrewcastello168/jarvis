import { createHash } from 'node:crypto';
import type { Knex } from 'knex';
import type { Article, ArticleRow, Source } from './types';

const digest = (values: string[]) => createHash('sha256').update(JSON.stringify(values)).digest('hex');
const normalized = (value: string) => value.normalize('NFKC').trim().replace(/\s+/gu, ' ').toLowerCase();

function identities(sourceId: string, item: Article) {
  // A fingerprint can deduplicate strong syndication identities within one source and hostname.
  const fingerprint = item.author && item.publishedAt && item.excerpt.length >= 160 ? digest([
    new URL(item.canonicalUrl).hostname, normalized(item.title), normalized(item.excerpt),
    normalized(item.author), item.publishedAt.toISOString(),
  ]) : null;
  const keys = [digest(['url', item.canonicalUrl])];
  if (item.externalId) keys.push(digest(['external', sourceId, item.externalId]));
  if (fingerprint) keys.push(digest(['fingerprint', sourceId, fingerprint]));
  return { keys, fingerprint };
}

export async function storeArticles(tx: Knex.Transaction, source: Source, items: Article[], now: Date) {
  if (!items.length) return { inserted: 0, duplicates: 0, conflicts: 0 };
  // Serializing only batched identity writes prevents two sources from creating the same URL.
  await tx.raw('select pg_advisory_xact_lock(4849158, 42)');
  const entries = items.map(item => ({ item, ...identities(source.id, item) }));
  const keys = [...new Set(entries.flatMap(entry => entry.keys))];
  const matches = await tx<ArticleRow>('jarvis_articles').whereRaw('identity_keys && ?::text[]', [keys])
    .select('id', 'identity_keys', 'attribution_ids');
  const byKey = new Map<string, Pick<ArticleRow, 'id' | 'identity_keys' | 'attribution_ids'>>();
  for (const row of matches) for (const key of row.identity_keys) byKey.set(key, row);

  let inserted = 0;
  let duplicates = 0;
  let conflicts = 0;
  for (const { item, keys: aliases, fingerprint } of entries) {
    const related = new Map(aliases.flatMap(key => {
      const row = byKey.get(key);
      return row ? [[row.id, row] as const] : [];
    }));
    if (related.size > 1) { conflicts++; continue; }
    const existing = related.values().next().value;
    if (existing) {
      duplicates++;
      const nextKeys = [...new Set([...existing.identity_keys, ...aliases])].slice(0, 64);
      const attributions = [...new Set([...existing.attribution_ids, source.id])].slice(0, 32);
      if (nextKeys.length !== existing.identity_keys.length || attributions.length !== existing.attribution_ids.length) {
        await tx<ArticleRow>('jarvis_articles').where({ id: existing.id }).update({
          identity_keys: nextKeys, attribution_ids: attributions, updated_at: now,
        });
        existing.identity_keys = nextKeys;
        existing.attribution_ids = attributions;
        for (const key of nextKeys) byKey.set(key, existing);
      }
      continue;
    }
    const [row] = await tx<ArticleRow>('jarvis_articles').insert({
      source_id: source.id, external_id: item.externalId, canonical_url: item.canonicalUrl, title: item.title,
      excerpt: item.excerpt, content: item.content, author: item.author, image: item.image, fingerprint,
      identity_keys: aliases, attribution_ids: [source.id], topics: [...new Set([...item.topics, ...source.topics])].slice(0, 16),
      language: item.language ?? source.language, published_at: item.publishedAt, fetched_at: now,
    }).returning(['id', 'identity_keys', 'attribution_ids']);
    for (const key of row.identity_keys) byKey.set(key, row);
    inserted++;
  }
  return { inserted, duplicates, conflicts };
}
