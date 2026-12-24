import { createHash } from 'node:crypto';
import type { ArticleRow } from '../discovery/types.js';

export type SignalKind = 'interest' | 'watchlist' | 'goal' | 'project' | 'memory' | 'source' | 'feedback' | 'related_topic';
export type Signal = { kind: SignalKind; text: string; priority: number; sourceId?: string; mappedSourceIds?: string[] };
export type RecommendationType = 'direct' | 'related' | 'exploration';
export type Method = 'ai' | 'mock' | 'heuristic';
export type Recommendation = { articleId: string; score: number; explanation: string; recommendationType: RecommendationType };
export type RankedArticle = ArticleRow & { relevance?: {
  score: number; explanation: string; recommendationType: RecommendationType; method: Method; seenAt: Date | null;
} };
export type Candidate = {
  article: ArticleRow; articleHash: string; reasons: string[]; kinds: SignalKind[]; type: RecommendationType; score: number;
};
export type Evaluation = { key: string; requestId: string; at: number; rejected?: boolean };
export type RadarState = {
  user_id: string; revision: string; input_revision: string | null; last_revision: string | null;
  last_context_fingerprint: string | null; last_policy_version: string | null;
  last_collection_at: Date | null; lease_id: string | null; lease_until: Date | null;
  ai_run_day: Date | string | null; ai_runs_today: number; next_ai_at: Date; last_candidates_fingerprint: string | null;
  next_run_at: Date; requested_at: Date | null; last_ranked_at: Date | null; run_day: Date | string | null;
  runs_today: number; last_outcome: string | null; evaluations: Evaluation[];
};
export type Watchlist = {
  id: string; user_id: string; topic: string | null; normalized_topic: string | null; source_id: string | null;
  priority: number; enabled: boolean; updated_at: Date; topic_id: string | null; discovery_key: string | null;
};
export type Feedback = {
  user_id: string; article_id: string; vote: -1 | 1 | null; bookmarked_at: Date | null;
  dismissed_at: Date | null; updated_at: Date;
};

export const recentMs = 7 * 86_400_000;
export const evaluationMs = 21 * 86_400_000;
export const fingerprint = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
export const utcDay = () => new Date().toISOString().slice(0, 10);
