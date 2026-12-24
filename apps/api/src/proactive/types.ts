import type { Knex } from 'knex';
import { notificationDefaults } from './config.js';

export const policy = 'proactive-v1';
export const hour = 3_600_000;
export const day = 24 * hour;
export type Kind = 'briefing' | 'radar' | 'insight';
export type Scope = 'briefings' | 'alerts';
export type Evidence = {kind:'monitor'; id:string; source:'topic'|'lapse'; articleId?:string} | PersonalEvidence;
export type PersonalEvidence =
  | { kind: 'goal'; id: string; target: string }
  | { kind: 'project'; id: string; articleId: string }
  | { kind: 'watchlist'; id: string; articleId: string };
export type BriefingContent = { monitors?: {id:string; at:string}[]; scheduledTime?: string; articles: { id: string; excerpt: string }[]; insight?: Evidence; lapseStatus?: 'empty' | 'unavailable'; pluginExecutionId?: string };
export type Briefing = {
  id: string; user_id: string; kind: 'daily' | 'manual'; local_date: Date | string; timezone: string;
  status: 'queued' | 'generating' | 'ready' | 'failed'; content: BriefingContent;
  method: 'local' | 'mock' | 'ai' | null; request_id: string; ai_started_at: Date | null;
  generation_attempts: number; generated_at: Date | null; expires_at: Date; policy: string; created_at: Date; updated_at: Date;
};
export type Event = {
  id: string; user_id: string; kind: Kind; title: string; body: string; created_at: Date; read_at: Date | null;
  expires_at: Date; article_id: string | null; briefing_id: string | null; evidence: Evidence | null;
  event_key: string; related_articles: string[]; local_date: string; updated_at: Date; priority: number;
};
export type Device = {
  id: string; user_id: string; installation_id: string; family_id: string; revision: string; platform: 'ios' | 'android';
  token_digest: string | null; token_ciphertext: string | null; revoked_at: Date | null; last_seen_at: Date; updated_at: Date;
  permission: 'granted' | 'denied' | 'undetermined';
};
export type State = {
  user_id: string; revision: string; lease_token: string | null; lease_until: Date | null;
  next_briefing_at: Date | null; next_alert_at: Date | null; manual_requested_at: Date | null;
  last_radar_at: Date | null; last_insight_at: Date | null;
};

export async function briefingTime(db: Knex, notifications: { briefingTime?: string }) {
  if (notifications.briefingTime) return notifications.briefingTime;
  if (!(await db.raw("select to_regclass('jarvis_proactive_policy') as policy")).rows[0].policy) return notificationDefaults.briefingTime;
  const global = await db('jarvis_proactive_policy').where({ singleton: true }).first('briefing_local_time');
  return global?.briefing_local_time.slice(0, 5) ?? notificationDefaults.briefingTime;
}

export async function settings(db: Knex, userId: string, lock = false) {
  const query = db('jarvis_profiles as pr').join('jarvis_preferences as p', 'p.user_id', 'pr.user_id')
    .join('jarvis_users as u', 'u.id', 'pr.user_id').where({ 'u.id': userId, 'u.status': 'active' })
    .whereNotNull('pr.onboarded_at');
  if (lock) query.forShare('u', 'pr', 'p');
  const row = await query.first('pr.timezone', 'pr.channel_model', 'p.notifications', 'p.privacy');
  if (!row) return null;
  return { zone: row.timezone as string, prefs: { ...notificationDefaults, ...row.notifications,
    briefingTime: await briefingTime(db, row.notifications) } as typeof notificationDefaults,
    channels: row.channel_model === true, personalized: row.privacy?.personalization !== false };
}

export function eventEnabled(kind: Kind, value: NonNullable<Awaited<ReturnType<typeof settings>>>, evidence?:Evidence|null) {
  if (kind === 'briefing') return value.prefs.briefing;
  if (!value.personalized) return false;
  if (evidence?.kind==='monitor') return evidence.source==='topic' ? value.prefs.radarAlerts : value.prefs.reminders;
  return kind === 'radar' ? value.prefs.radarAlerts : value.prefs.personalInsights;
}

export function activeFamily(db: Knex, now: Date) {
  return db('jarvis_sessions as s').whereNull('s.revoked_at').whereNull('s.rotated_at')
    .where('s.expires_at', '>', now);
}
