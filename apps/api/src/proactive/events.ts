import type { Knex } from 'knex';
import type { Config } from '../config.js';
import { activeFamily, type Briefing, type Device, type Event, type Kind, type Evidence, day } from './types.js';

type NewEvent = {
  user: string; kind: Kind; eventKey: string; title: string; body: string; localDay: string;
  briefing?: Briefing; articleId?: string; related?: string[]; evidence?: Evidence; expiresAt: Date; priority?: number;
};

export async function addEvent(db: Knex, config: Config, event: NewEvent, push: boolean, now: Date) {
  const [row] = await db<Event>('jarvis_notifications').insert({
    user_id: event.user, kind: event.kind, event_key: event.eventKey, title: event.title, body: event.body,
    local_date: event.localDay, briefing_id: event.briefing?.id ?? null, article_id: event.articleId ?? null, related_articles: event.related ?? [],
    evidence: event.evidence ?? null, expires_at: event.expiresAt, priority: event.priority ?? 1, created_at: now, updated_at: now,
  }).onConflict(['user_id', 'event_key']).ignore().returning('id');
  if (!row) return false;
  const mode = config.proactive.pushMode;
  if (push && mode !== 'disabled' && config.proactive.pushKey) {
    const devices = await db<Device>('jarvis_devices as d').where('d.user_id', event.user).whereNull('d.revoked_at')
      .where('d.last_seen_at', '>=', new Date(+now - 60 * day))
      .whereExists(activeFamily(db, now).whereRaw('s.user_id = d.user_id and s.family_id = d.family_id').select(1))
      .orderBy('d.last_seen_at', 'desc').orderBy('d.id').limit(5).select('d.id', 'd.revision');
    if (devices.length) await db('jarvis_notification_history').insert(devices.map(device => ({
      user_id: event.user, notification_id: row.id, device_id: device.id, device_revision: device.revision,
      provider: mode, next_at: now, created_at: now, updated_at: now,
    })));
  }
  return true;
}
