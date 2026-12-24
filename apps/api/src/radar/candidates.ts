import type { Knex } from 'knex';
import type { ArticleRow } from '../discovery/types.js';
import { fingerprint, recentMs, type Candidate, type Signal, type SignalKind } from './types.js';

export const normalized = (value: string) => value.normalize('NFKC').trim().toLowerCase().replace(/\s+/gu, ' ');
const stop = new Set('a an and are as at be by for from how in is it of on or that the this to was we with you your dan di ke dari untuk pada yang dengan ini itu atau saya kamu tentang akan sudah adalah juga jadi sebuah para dalam atas'.split(' '));
export function words(value: string, limit = 24) {
  return [...new Set((normalized(value).match(/[\p{L}\p{N}][\p{L}\p{M}\p{N}]{0,31}/gu) ?? []).filter(word => !stop.has(word)))].slice(0, limit);
}
const documentSql = "to_tsvector('simple', normalize(lower(title || ' ' || excerpt), NFKC))";

export function articleQuery(db: Knex, signals: Signal[], now = new Date()) {
  const terms = [...new Set(signals.flatMap(signal => words(signal.text, 8)))].slice(0, 120);
  const topics = [...new Set(signals.map(signal => normalized(signal.text)).filter(Boolean))];
  const sourceIds = [...new Set(signals.flatMap(signal => signal.sourceId ? [signal.sourceId] : signal.mappedSourceIds ?? []))];
  const base = db<ArticleRow>('jarvis_articles').whereRaw('coalesce(published_at, fetched_at) >= ?', [new Date(+now - recentMs)]);
  if (!terms.length && !topics.length && !sourceIds.length) return base.whereRaw('false');
  return base.where(builder => {
    if (terms.length) builder.orWhereRaw(`${documentSql} @@ to_tsquery('simple', ?)`, [terms.join(' | ')]);
    if (topics.length) builder.orWhereRaw('topics && ?::text[]', [topics]);
    if (sourceIds.length) builder.orWhereRaw('attribution_ids && ?::uuid[]', [sourceIds]);
  });
}

type MatchArticle = Pick<ArticleRow, 'attribution_ids' | 'topics' | 'title' | 'excerpt'>;

function articleTerms(article: MatchArticle) {
  const metadata = article.topics.map(normalized);
  return { metadata, tokens: new Set(words([article.title, article.excerpt, ...metadata].join(' '), 180)) };
}

function signalTerms(signal: Signal) {
  return { signal, name: normalized(signal.text), target: words(signal.text, 8) };
}

function strength({ signal, target, name }: ReturnType<typeof signalTerms>, article: MatchArticle,
  { metadata, tokens }: ReturnType<typeof articleTerms>) {
  if (signal.sourceId) return article.attribution_ids.includes(signal.sourceId) ? 'exact' : null;
  if (!target.length) return null;
  const common = target.filter(word => tokens.has(word)).length;
  if (metadata.includes(name) || common === target.length) return 'exact';
  return common > 0 && (common >= 2 || target.length === 2 && target.some(word => word.length >= 4 && tokens.has(word))) ? 'partial' : null;
}

export function matching(signal: Signal, article: MatchArticle) {
  return strength(signalTerms(signal), article, articleTerms(article));
}

const reasons: Record<SignalKind, string> = {
  interest: 'Matches one of your interests.',
  watchlist: 'Matches a channel you follow.',
  goal: 'Connects to one of your active goals.',
  project: 'Connects to one of your active projects.',
  memory: 'Connects to a relevant preference or skill you confirmed.',
  source: 'Comes from a source you follow.',
  feedback: 'Shares a topic with an article you liked.',
  related_topic: 'Connects to a keyword related to a topic you follow.',
};

export function shortlist(articles: ArticleRow[], signals: Signal[], options: {
  count: number; explore: boolean; channels?: boolean; language?: string; votes: Map<string, number>; dismissed: Set<string>;
}) {
  // Tokenize each subscription and article once even when many topics have aliases.
  const prepared = signals.map(signalTerms);
  const candidates = articles.flatMap((article): Candidate[] => {
    if (options.dismissed.has(article.id)) return [];
    const terms = articleTerms(article);
    const matches = prepared.map(item => ({ signal: item.signal, strength: strength(item, article, terms) })).filter(item => item.strength);
    if (!matches.length) return [];
    const exact = matches.filter(item => item.strength === 'exact').map(item => item.signal);
    const direct = exact.some(item => ['interest', 'watchlist', 'source'].includes(item.kind));
    if (options.channels && !direct) return [];
    const type = direct ? 'direct' : exact.length ? 'related' : 'exploration';
    const chosen = exact.length ? exact : matches.map(item => item.signal);
    const kinds = [...new Set(chosen.map(signal => signal.kind))];
    const freshness = Math.max(0, 5 - (Date.now() - +(article.published_at ?? article.fetched_at)) / 86_400_000);
    const language = article.language?.split('-')[0] === options.language ? 3 : 0;
    const topicalEvidence = options.channels && exact.some(signal => signal.kind === 'watchlist' &&
      (article.topics.includes(normalized(signal.text)) || signal.mappedSourceIds?.some(id => article.attribution_ids.includes(id)))) ? 4 : 0;
    const score = Math.max(0, Math.min(100, Math.round(
      (type === 'direct' ? 72 : type === 'related' ? 60 : 57) + Math.max(...chosen.map(item => item.priority)) * 3 +
      Math.min(3, kinds.length - 1) * 2 + freshness + language + topicalEvidence,
    )));
    return [{ article, type, score, kinds,
      reasons: type === 'exploration' ? ['Shares keywords with a topic you follow.'] : kinds.map(kind => reasons[kind]),
      articleHash: fingerprint([article.id, article.title, article.excerpt, article.topics, article.attribution_ids, article.published_at, article.language]),
    }];
  }).sort((a, b) => adjusted(b) - adjusted(a) || a.article.id.localeCompare(b.article.id));
  function adjusted(candidate: Candidate) {
    const vote = options.votes.get(candidate.article.id) ?? 0;
    return candidate.score + (vote > 0 ? 5 : vote < 0 ? -28 : 0);
  }
  const matches = candidates.filter(item => item.type !== 'exploration');
  const allowance = options.explore && matches.length ? Math.min(2, Math.floor(options.count / 5)) : 0;
  const exploration = candidates.filter(item => item.type === 'exploration').slice(0, allowance);
  return [...matches.slice(0, options.count - exploration.length), ...exploration];
}
