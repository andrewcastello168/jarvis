import { createHash } from 'node:crypto';
import type { Knex } from 'knex';
import { ensureCoverage, markRadarDue } from '../topics/catalog.js';
import { conflict } from './security.js';

// Both preview and commit use the catalog identity lock. Commit requires a fresh
// preview of the same pair, with the same references and metadata.
export async function mergeTopics(tx: Knex.Transaction, from: string, into: string, expected?: string) {
  if (from === into) throw conflict('Choose two different topics.');
  await tx.raw('select pg_advisory_xact_lock(4849158, 71)');
  const ids = [from, into];
  const topics = await tx('jarvis_topics').whereIn('id', ids).orderBy('id').forUpdate();
  const source = topics.find((t) => t.id === from);
  const target = topics.find((t) => t.id === into);
  if (
    !source ||
    !target ||
    target.paused ||
    (source.language && target.language && source.language !== target.language) ||
    (source.master && !target.master) ||
    (source.category && target.category && source.category !== target.category)
  )
    throw conflict('Choose compatible topics and an active destination. Keep the master topic.');
  const jobs = await tx('jarvis_topic_jobs').whereIn('topic_id', ids).orderBy('key').forUpdate();
  if (jobs.some((job) => ['running', 'review'].includes(job.state)))
    throw conflict('Finish the current source review or run first.');
  const aliases = await tx('jarvis_topic_aliases').whereIn('topic_id', ids).orderBy('normalized_alias').forUpdate();
  if (aliases.length > 33) throw conflict('The merged topic would have too many aliases.');
  const watches = await tx('jarvis_watchlists')
    .whereIn('topic_id', ids)
    .select('id', 'user_id', 'enabled', 'topic_id', 'priority')
    .orderBy('id')
    .forUpdate();
  const mappings = await tx('jarvis_topic_sources')
    .whereIn('topic_id', ids)
    .select('source_id', 'topic_id', 'status')
    .orderBy(['source_id', 'topic_id'])
    .forUpdate();
  const existing = new Map(watches.filter((w) => w.enabled && w.topic_id === into).map((w) => [w.user_id, w]));
  const incoming = watches.filter((w) => w.enabled && w.topic_id === from);
  const duplicates = incoming.filter((w) => existing.has(w.user_id));
  const digest = createHash('sha256')
    .update(JSON.stringify([from, into, topics, aliases, watches, mappings]))
    .digest('hex');
  const preview = {
    from: source.name,
    into: target.name,
    follows: incoming.length,
    duplicates: duplicates.length,
    sources: new Set(mappings.map((m) => m.source_id)).size,
    aliases: aliases.length - 1,
    digest,
  };
  if (!expected) return preview;
  if (expected !== digest) throw conflict('Topic data changed. Review the merge again.');

  // Preserve disabled watchlists and original labels. Fold only active duplicates.
  for (const old of duplicates) {
    const keep = existing.get(old.user_id)!;
    await tx('jarvis_watchlists')
      .where({ id: keep.id })
      .update({ priority: Math.max(keep.priority, old.priority) });
  }
  if (duplicates.length)
    await tx('jarvis_watchlists')
      .whereIn(
        'id',
        duplicates.map((w) => w.id),
      )
      .update({ enabled: false, onboarding_selection: false });
  await tx('jarvis_watchlists').where({ topic_id: from }).update({ topic_id: into, updated_at: new Date() });
  await tx('jarvis_topic_aliases').where({ topic_id: from }).update({ topic_id: into, origin: 'operator' });
  // Article associations are normalized labels and source IDs. Keep article,
  // bookmark and briefing IDs stable. Existing destination rejections win.
  await tx.raw(
    `delete from jarvis_topic_sources m where m.topic_id=? and exists
    (select 1 from jarvis_topic_sources n where n.topic_id=? and n.source_id=m.source_id)`,
    [from, into],
  );
  await tx('jarvis_topic_sources').where({ topic_id: from }).update({ topic_id: into });
  await tx('jarvis_web_search_usage').where({ topic_id: from }).update({ topic_id: into });
  await tx('jarvis_topic_jobs').where({ topic_id: from, kind: 'resolve' }).update({ topic_id: into });
  await tx('jarvis_topics').where({ id: from }).delete();
  await ensureCoverage(tx, into, null);
  await markRadarDue(tx, into);
  return preview;
}
