import { Controller, Get, Inject, Param, Query, UseGuards } from '@nestjs/common';
import type { Knex } from 'knex';
import { z } from 'zod';
import { AccessGuard } from '../auth';
import { DB } from '../config';
import { ApiError, validate } from '../http';
import { publicSource } from './registry';
import type { ArticleRow, Source } from './types';
import { publicLink } from './urls';

const id = z.uuid();
const page = {
  limit: z.coerce.number().int().min(1).max(50).default(24),
  offset: z.coerce.number().int().min(0).max(10000).default(0),
};
const sourceQuery = z.strictObject(page);
const articleQuery = sourceQuery.extend({ sourceId: id.optional() });
export type PublicArticleFields = Pick<ArticleRow, 'id' | 'source_id' | 'canonical_url' | 'title' | 'excerpt' |
  'author' | 'topics' | 'published_at' | 'fetched_at' | 'attribution_ids'>;

@Controller('discovery')
@UseGuards(AccessGuard)
export class DiscoveryController {
  constructor(@Inject(DB) private readonly db: Knex) {}

  @Get('sources')
  async sources(@Query() raw: unknown) {
    const { limit, offset } = validate(sourceQuery, raw);
    const rows = await this.db<Source>('jarvis_sources').orderByRaw('lower(name)').orderBy('id').limit(limit + 1).offset(offset);
    return { items: rows.slice(0, limit).map(source => ({ ...publicSource(source), website: publicLink(source.website_url ?? undefined)?.href ?? null })),
      hasMore: rows.length > limit };
  }

  @Get('articles')
  async articles(@Query() raw: unknown) {
    const { limit, offset, sourceId } = validate(articleQuery, raw);
    const query = this.db<ArticleRow>('jarvis_articles').select(
      'id', 'source_id', 'canonical_url', 'title', 'excerpt', 'author', 'topics', 'published_at', 'fetched_at', 'attribution_ids',
    );
    if (sourceId) query.whereRaw('?::uuid = any(attribution_ids)', [sourceId]);
    const rows = await query.orderByRaw('coalesce(published_at, fetched_at) desc').orderBy('id', 'desc').offset(offset).limit(limit + 1);
    return { items: await presentArticles(this.db, rows.slice(0, limit)), hasMore: rows.length > limit };
  }

  @Get('articles/:id')
  async article(@Param('id') key: string) {
    const item = await this.db<ArticleRow>('jarvis_articles').where({ id: validate(id, key) }).first();
    if (!item) throw new ApiError(404, 'NOT_FOUND', 'This article is unavailable.');
    const [article] = await presentArticles(this.db, [item]);
    return { ...article, content: item.content, language: item.language };
  }
}

export async function presentArticles(db: Knex, items: PublicArticleFields[]) {
  const ids = [...new Set(items.flatMap(item => item.attribution_ids))];
  const rows = ids.length ? await db<Source>('jarvis_sources').whereIn('id', ids).select('id', 'name', 'website_url') : [];
  const names = new Map(rows.map(row => [row.id, { id: row.id, name: row.name, website: publicLink(row.website_url ?? undefined)?.href ?? null }]));
  return items.map(item => ({
    id: item.id, title: item.title, excerpt: item.excerpt, author: item.author,
    url: publicLink(item.canonical_url)?.href ?? null, topics: item.topics,
    publishedAt: item.published_at, fetchedAt: item.fetched_at, source: names.get(item.source_id),
    attributions: item.attribution_ids.flatMap(key => names.get(key) ?? []),
  }));
}
