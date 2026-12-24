import type { Model } from './config.js';
import type { CatalogHints } from './inferhub.js';
import type { Bid } from './bids.js';

export type Message = { role: 'user' | 'assistant' | 'system'; content: string };
export type StructuredOutput = { name: string; schema: Record<string, unknown>; validate: (value: unknown) => boolean };
export const finishReasons = ['stop', 'length', 'content_filter', 'tool_calls', 'function_call'] as const;
export type FinishReason = typeof finishReasons[number];
export type Exchange = {
  finish?: FinishReason;
  status?: number;
  hint?: string;
  settings?: string;
  latency: number;
  bid?: Bid;
  pricing?: 'standard' | 'fixed' | 'automatic';
  stream?: boolean;
  decision: string;
};
export type CompletionRequest = {
  model: Model;
  messages: Message[];
  structured?: StructuredOutput;
  authorizeRetry?: () => Promise<boolean>;
  onFinish?: (reason: FinishReason) => void;
  onExchange?: (entry: Exchange) => void;
  onBidAccepted?: (bid: Bid) => void;
};
export type TokenUsage = {
  inputTokens?: number; outputTokens?: number; cachedTokens?: number; confirmedMicros?: number;
};
export type CompletionResponse = { text: string; usage?: TokenUsage; structured?: unknown };
export type StreamEvent = { type: 'delta'; text: string } | { type: 'usage'; usage: TokenUsage };
export type CatalogEntry = {
  id: string;
  hints?: CatalogHints;
  pricing?: { input_usd_per_million: number; output_usd_per_million: number };
};

export interface AiProvider {
  readonly key: string;
  readonly name: string;
  readonly simulated: boolean;
  readonly available: boolean;
  complete(request: CompletionRequest, signal: AbortSignal): Promise<CompletionResponse>;
  stream(request: CompletionRequest, signal: AbortSignal): AsyncIterable<StreamEvent>;
  discover?(signal: AbortSignal): Promise<CatalogEntry[]>;
}

export const failures = {
  PROVIDER_AUTH: [502, 'Provider authentication failed.', false],
  PROVIDER_BALANCE: [502, 'Insufficient provider balance.', false],
  PROVIDER_BID_LIMIT: [503, 'No provider accepted the price limit for this model.', false],
  PROVIDER_MODEL: [502, 'Model unavailable or endpoint unsupported.', false],
  PROVIDER_UNAVAILABLE: [503, 'The AI provider is unavailable. Try again later.', true],
  PROVIDER_BUSY: [429, 'The AI provider is busy. Try again shortly.', true],
  PROVIDER_SATURATED: [429, 'This model is at capacity. Try again later or ask the owner to switch models.', true],
  PROVIDER_RATE_LIMITED: [429, 'The AI provider has limited requests. Wait before trying again.', true],
  PROVIDER_REJECTED: [422, 'The provider could not process this message.', false],
  OUTPUT_LIMIT_REACHED: [502, 'The model reached its reply limit before returning an answer. Ask the owner to check the output limit.', true],
  EMPTY_PROVIDER_RESPONSE: [502, 'The model finished without returning an answer. Try another model or ask the owner to check its settings.', true],
  INCOMPLETE_PROVIDER_STREAM: [502, 'The connection ended before the model finished sending its reply. Usage may still count.', true],
  INVALID_PROVIDER_RESPONSE: [502, 'The provider returned an incomplete or invalid response.', true],
  AI_TIMEOUT: [504, 'Generation timed out. You can try again.', true],
  AI_CANCELLED: [499, 'Generation stopped.', true],
  INPUT_LIMIT: [400, 'This conversation is too long. Start a new chat or shorten your message.', false],
  MODEL_CAPABILITY: [422, 'The selected model cannot perform this request.', false],
  AI_BUDGET_EXCEEDED: [402, 'An AI spending limit has been reached for this period.', false],
  AI_CAPACITY: [429, 'Assistant is at capacity. Try again shortly.', true],
  AI_RATE_LIMITED: [429, 'You’ve sent several messages recently. Try again shortly.', true],
  AI_DUPLICATE_REQUEST: [409, 'This request has already been submitted.', false],
} as const;

export class AiFailure extends Error {
  traceId?: string;
  constructor(readonly code: keyof typeof failures, readonly unbilled = false, readonly adminHint?: string) {
    super(failures[code][1]);
  }

  get status() { return failures[this.code][0]; }
  get retryable() { return failures[this.code][2]; }
}
