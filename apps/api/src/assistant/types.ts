import type { Knex } from 'knex';
import { z } from 'zod';
import { ApiError } from '../http.js';

export const kinds = ['fact', 'preference', 'interest', 'goal', 'skill', 'work', 'project', 'decision'] as const;
export type Kind = typeof kinds[number];
export type Privacy = {
  pluginRoutingAi?: boolean; personalization?: boolean; radarAiConsent?: boolean; personalMemory?:boolean; automaticMemory?: boolean; memoryAutoConfirm?: boolean; conversationRetentionDays?: 30 | 90 | 365;
};
export type ChatRow = {
  id: string; user_id: string; title: string; channel: 'text' | 'voice'; archived_at: Date | null;
  created_at: Date; updated_at: Date; last_activity_at: Date;
};
export type MessageRow = {
  id: string; user_id: string; conversation_id: string; sequence: number; role: 'user' | 'assistant'; channel: ChatRow['channel'];
  body: string | null; reply_to: string | null; request_id: string | null;
  status: 'completed' | 'generating' | 'failed' | 'cancelled' | 'interrupted'; error_code: string | null;
  provider_key: string | null; model_id: string | null; lease_until: Date | null; created_at: Date; finished_at: Date | null;
  extraction_state: 'none' | 'pending' | 'processing' | 'done' | 'skipped'; extraction_request_id: string | null;
  extraction_after: Date | null; extraction_attempts: number; local_only: boolean; context_suppressed: boolean;
};
export type MemoryRow = {
  id: string; user_id: string; lineage_id: string; kind: Kind; canonical_key: string; fingerprint: string; body: string | null;
  status: 'candidate' | 'active' | 'archived' | 'superseded'; origin: 'automatic' | 'manual' | 'deleted';
  proposed_action: 'CREATE' | 'UPDATE' | 'MERGE' | 'ARCHIVE' | null;
  revision: number; confirmed_at: Date | null; expires_at: Date | null; created_at: Date; updated_at: Date;
};
export type ProjectRow = {
  id: string; user_id: string; title: string; summary: string; status: 'active' | 'paused' | 'completed' | 'archived';
  target_date: Date | string | null; created_at: Date; updated_at: Date;
};

export const title = z.string().trim().min(1).max(120);
export const id = z.uuid();
export const search = z.string().trim().max(100);
export const pageSize = 40;
export const cutoff = (privacy: Privacy) => new Date(Date.now() - (privacy.conversationRetentionDays ?? 90) * 86_400_000);
export const unavailable = () => new ApiError(404, 'NOT_FOUND', 'This item is unavailable.');
export const conflict = (message: string) => new ApiError(409, 'ASSISTANT_CONFLICT', message);
export const like = (value: string) => '%' + value.replace(/[\\%_]/g, '\\$&') + '%';

export async function privacyFor(db: Knex, userId: string, lock = false) {
  const query = db<{ user_id: string; privacy: Privacy }>('jarvis_preferences').where({ user_id: userId });
  if (lock) query.forShare();
  const row = await query.first('privacy');
  return row?.privacy ?? {};
}

export async function lockOwner(tx: Knex.Transaction, userId: string) {
  if (!await tx('jarvis_users').where({ id: userId }).forUpdate().first('id')) throw unavailable();
}
