import type { Knex } from 'knex';
import { normalizeTopic } from '../schemas.js';

// A user may type a known abbreviation and continue without tapping a suggestion.
// Only exact aliases should alter recommendation context, never fuzzy matches.
export async function backgroundLabel(db: Knex, input: string) {
  if (!input) return '';
  const matches = await db('jarvis_backgrounds').whereRaw(
    'exists (select 1 from unnest(aliases) label where lower(label) = ?)', [normalizeTopic(input)],
  ).limit(2).pluck<string[]>('name');
  return matches.length === 1 ? matches[0] : input;
}

// The small curated dictionary needs no optional PostgreSQL extensions. Rank exact
// aliases and token prefixes ahead of overlapping trigrams (typos and omissions).
export async function suggestBackgrounds(db: Knex, input: string) {
  const term = normalizeTopic(input).replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  if (term.length < 2) return [];
  const result = await db.raw(`
    with labels as (
      select name, lower(label) as label from jarvis_backgrounds
      cross join lateral unnest(array[name::text] || aliases) as options(label)
    ), query as (select ?::text as term),
    scored as (
      select name, case
        when label = term then 4
        when position(term in label) > 0 then 3
        when to_tsvector('simple', label) @@ to_tsquery('simple', replace(term, ' ', ':* & ') || ':*') then 2
        when length(term) >= 4 then (
          select count(*)::float / (length(term) - 2) from generate_series(1, length(term) - 2) i
          where position(substr(term, i, 3) in label) > 0
        ) else 0 end as score
      from labels cross join query
    )
    select name from scored group by name having max(score) >= 0.55
    order by max(score) desc, length(name), name limit 6
  `, [term]);
  return (result.rows as { name: string }[]).map(row => row.name);
}
