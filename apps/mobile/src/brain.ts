import type { PluginActivity } from './plugin';

export type Turn = {
  id: string; prompt: string; promptId?: string; date: string; response: string;
  status: 'completed' | 'generating' | 'failed' | 'cancelled' | 'interrupted';
  activity?: PluginActivity;
  localOnly?: boolean;
  error?: { code: string; message: string; retryable: boolean };
};

export type Conversation = { id: string; title: string; channel: 'text' | 'voice'; archivedAt: string | null; updatedAt: string };
export type ConversationDetail = Conversation & { turns: Turn[]; before: number | null; memory: { active: number; suggested: number; processing: boolean } };
export type Page<T> = { items: T[]; hasMore: boolean };

export type AiMetadata = {
  mode: 'disabled' | 'mock' | 'inferhub'; available: boolean; localPlugins?: boolean;
  provider: { name: string; simulated: boolean } | null;
  activeModel: string | null;
  models: { id: string; name: string; streaming: boolean; structuredOutput: boolean; maxInputTokens: number; maxOutputTokens: number }[];
};

export type UsageWindow = {
  period: 'daily' | 'monthly'; startsAt: string; requests: number; inputTokens: number; outputTokens: number;
  cachedTokens: number; missingUsage: number; estimatedMicros: number; confirmedMicros: number;
  heldMicros: number; reservedMicros: number; limitMicros: number; remainingMicros: number;
};

export type AiUsage = { simulated: boolean; currency: string; windows: UsageWindow[] };
