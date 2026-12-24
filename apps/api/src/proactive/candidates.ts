import type { Knex } from 'knex';
import type { ArticleRow } from '../discovery/types.js';
import { matching, words } from '../radar/candidates.js';
import type { Watchlist } from '../radar/types.js';
import { monitorStorage } from './monitor-storage.cjs';
import { subscriptionSignals } from '../topics/signals.js';
import { calendarDate } from '../schemas.js';
import { daysAfter } from './time.js';
import { day, type PersonalEvidence, type Evidence } from './types.js';

export type Ranked = ArticleRow & { score: number; recommendation_type: string };
export function completedFeed(db: Knex, owner: string, now: Date) {
  return db<Ranked>('jarvis_articles as a').join('jarvis_feed as f', 'f.article_id', 'a.id')
    .leftJoin('jarvis_feedback as b', function () { this.on('b.article_id', '=', 'a.id').on('b.user_id', '=', 'f.user_id'); })
    .where('f.user_id', owner).where('f.expires_at', '>', now).whereNull('b.dismissed_at')
    .whereRaw('b.vote is distinct from -1').whereNot('f.recommendation_type', 'exploration')
    .whereRaw('coalesce(a.published_at,a.fetched_at) <= ?', [now]);
}
export function rankedArticles(db: Knex, owner: string, now: Date, days: number, threshold: number) {
  return completedFeed(db, owner, now).where('f.score', '>=', threshold)
    .whereRaw('coalesce(a.published_at,a.fetched_at) >= ?', [new Date(+now - days * day)])
    .select<Ranked[]>('a.*', 'f.score', 'f.recommendation_type')
    .orderBy('f.score', 'desc').orderByRaw('coalesce(a.published_at,a.fetched_at) desc').orderBy('a.id').limit(12);
}

export async function followed(db: Knex, owner: string, stories: Ranked[], channels = false) {
  if (!stories.length) return [];
  const watches = await db<Watchlist>('jarvis_watchlists').where({ user_id: owner, enabled: true })
    .modify(query => { if (channels) query.whereNotNull('topic_id'); })
    .orderBy('priority', 'desc').orderBy('id').limit(channels ? 40 : 20);
  const signals = await subscriptionSignals(db, watches);
  return stories.map(article => {
    const priority = Math.max(0, ...signals.filter(signal => signal.kind !== 'related_topic' && matching(signal, article) === 'exact')
      .map(signal => signal.priority));
    return { article, priority };
  }).sort((a, b) => b.priority - a.priority || b.article.score - a.article.score);
}

// Collapse syndication, headline punctuation changes and minor rewordings.
// Require several common terms before merging non-identical headlines.
export function distinctStories(ranked: Ranked[]) {
  const accepted: { id: string; url: string; terms: Set<string> }[] = [];
  return ranked.filter(article => {
    const terms = new Set(words(article.title, 40));
    for (const earlier of accepted) {
      if (earlier.id === article.id || earlier.url === article.canonical_url) return false;
      const overlap = [...terms].filter(word => earlier.terms.has(word)).length;
      const longest = Math.max(terms.size, earlier.terms.size);
      if (overlap && (overlap === longest || (overlap >= 4 && overlap / longest >= 0.8))) return false;
    }
    accepted.push({ id: article.id, url: article.canonical_url, terms });
    return true;
  });
}

export async function findInsight(db: Knex, owner: string, localDay: string, stories: Ranked[]): Promise<PersonalEvidence | undefined> {
  const goal = await db('jarvis_goals').where({ user_id: owner, status: 'active' }).whereBetween('target_date', [localDay, daysAfter(localDay, 3)])
    .orderBy('target_date').orderBy('priority', 'desc').orderBy('id').first('id', 'target_date');
  if (goal) return { kind: 'goal', id: goal.id, target: calendarDate(goal.target_date)! };
  if (!stories.length) return undefined;

  const projects = await db('jarvis_projects').where({ user_id: owner, status: 'active' })
    .orderBy('updated_at', 'desc').orderBy('id').limit(8).select('id', 'title');
  for (const project of projects) {
    const story = stories.find(article => matching({ kind: 'project', text: project.title, priority: 3 }, article) === 'exact');
    if (story) return { kind: 'project', id: project.id, articleId: story.id };
  }

  const watches = await db<Watchlist>('jarvis_watchlists').where({ user_id: owner, enabled: true })
    .whereNotNull('topic').where('priority', '>=', 4).orderBy('priority', 'desc').orderBy('id').limit(10);
  for (const watch of watches) {
    const relevant = stories.filter(article => matching({ kind: 'watchlist', text: watch.topic!, priority: watch.priority }, article) === 'exact');
    if (relevant.length >= 2) return { kind: 'watchlist', id: watch.id, articleId: relevant[0].id };
  }
  return undefined;
}

export async function insightView(db: Knex, owner: string, evidence: Evidence) {
  if (evidence.kind === 'monitor') {
    if (await monitorStorage(db) !== 'ready') return null;
    const monitor = await db('jarvis_automations').where({id:evidence.id,user_id:owner,enabled:true,kind:evidence.source}).first();
    if (!monitor) return null;
    if (evidence.source==='lapse') {
      const granted = await db('jarvis_plugin_connections as c').join('jarvis_plugin_permissions as p','p.connection_id','c.id')
        .join('jarvis_plugins as l','l.id','c.plugin_id').where({'c.user_id':owner,'p.user_id':owner,'c.mode':'live','c.state':'active',
          'l.slug':'lapse','l.status':'approved','p.scope':'items:read'}).whereNull('p.revoked_at').where('c.expires_at','>',new Date()).first('c.id');
      return granted ? {title:'Upcoming in Lapse',body:'Check reminders and expirations for today and tomorrow.',action:'Review Lapse',target:{kind:'lapse' as const}} : null;
    }
    const watch = await db('jarvis_watchlists').where({id:monitor.watch_id,user_id:owner,enabled:true}).first();
    const article = evidence.articleId && await db('jarvis_articles').where({id:evidence.articleId}).first('title','id');
    return watch && article ? {title:watch.topic,body:article.title,action:'Read article',target:{kind:'article' as const,id:article.id as string}} : null;
  }
  if (evidence.kind === 'goal') {
    const row = await db('jarvis_goals').where({ id: evidence.id, user_id: owner, status: 'active', target_date: evidence.target }).first('title');
    const date = new Intl.DateTimeFormat('en', { month: 'long', day: 'numeric', year: 'numeric', timeZone: 'UTC' })
      .format(new Date(evidence.target + 'T12:00:00Z'));
    return row ? { title: 'A goal target', body: `${row.title} has a recorded target date of ${date}.`,
      action: 'Review your next step', target: { kind: 'goals' as const } } : null;
  }
  const article = await db<ArticleRow>('jarvis_articles').where({ id: evidence.articleId }).first();
  if (!article) return null;
  const project = evidence.kind === 'project';
  const row = await db(project ? 'jarvis_projects' : 'jarvis_watchlists').where({ id: evidence.id, user_id: owner })
    .where(project ? { status: 'active' } : { enabled: true }).first({ label: project ? 'title' : 'topic' });
  if (!row?.label || matching({ kind: project ? 'project' : 'watchlist', text: row.label, priority: 3 }, article) !== 'exact') return null;
  return { title: project ? 'Related to an active project' : 'An update from a channel you follow',
    body: `“${article.title}” matches ${row.label}.`, action: 'Read the source',
    target: { kind: 'article' as const, id: article.id } };
}
