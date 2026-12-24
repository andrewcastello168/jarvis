import { Inject, Injectable } from '@nestjs/common';
import type { Knex } from 'knex';
import { CONFIG, DB, type Config } from '../config.js';
import { DiscoveryPoller } from '../discovery/poller.js';
import { RadarRanking } from '../radar/ranking.js';
import type { Watchlist } from '../radar/types.js';
import { hasSubscriptionArticles } from './signals.js';

@Injectable()
export class TopicCollection {
  constructor(@Inject(DB) private readonly db: Knex, @Inject(CONFIG) private readonly config: Config,
    private readonly poller: DiscoveryPoller, private readonly radar: RadarRanking) {}

  async warm(owner: string, signal: AbortSignal, watchId?: string) {
    if (signal.aborted || !this.config.topics.immediateMs) return;
    if (watchId && !await this.db('jarvis_watchlists').where({ id: watchId, user_id: owner, enabled: true })
      .whereNotNull('topic_id').first('id')) return;
    // A known subscription can poll an approved due feed without disclosing its private label.
    const sources = this.db('jarvis_watchlists as w').join('jarvis_topic_sources as m', 'm.topic_id', 'w.topic_id')
      .join('jarvis_sources as s', 's.id', 'm.source_id')
      .where({ 'w.user_id': owner, 'w.enabled': true, 'm.status': 'active', 's.status': 'active' })
      .where('s.next_poll_at', '<=', new Date()).where('s.consecutive_failures', '<', 3);
    if (watchId) sources.where('w.id', watchId);
    const candidates = await sources.orderBy('w.priority', 'desc').orderBy('s.next_poll_at').orderBy('s.id').limit(5)
      .select<(Watchlist & { registered_source: string })[]>('w.*', { registered_source: 's.id' });
    const checked = new Set<string>();
    for (const watch of candidates) {
      if (signal.aborted) break;
      if (checked.has(watch.id)) continue;
      checked.add(watch.id);
      if (await hasSubscriptionArticles(this.db, watch)) continue;
      if (!signal.aborted) await this.poller.runCycle(signal, watch.registered_source, { retainLogs: false, dueOnly: true });
      break;
    }
    if (!signal.aborted) await this.radar.runOne(signal, owner, 'local');
  }
}
