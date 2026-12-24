import { outbound, retryAfter } from '../discovery/http.js';
import { endpointUrl } from '../discovery/urls.js';
import { setTimeout as delay } from 'node:timers/promises';
import { z } from 'zod';
import { catalogHints, validationHint } from './inferhub.js';
import { inferhubBids } from './bids.js';
import {
  AiFailure,
  finishReasons,
  type AiProvider,
  type CatalogEntry,
  type CompletionRequest,
  type CompletionResponse,
  type StreamEvent,
  type TokenUsage,
} from './contracts.js';

// Fixed origins and redirect rejection keep user and managed secrets bound to their vendor.
export const bases = {
  inferhub: 'https://api.inferhub.dev/v1',
  openai: 'https://api.openai.com/v1',
  google: 'https://generativelanguage.googleapis.com/v1beta/openai',
  anthropic: 'https://api.anthropic.com/v1',
};
const maxResponseBytes = 2 * 1024 * 1024;
const tokenCount = z.number().int().min(0).max(10_000_000);
const usageSchema = z
  .object({
    prompt_tokens: tokenCount.optional(),
    completion_tokens: tokenCount.optional(),
    prompt_tokens_details: z.object({ cached_tokens: tokenCount.optional() }).nullish(),
    cost: z
      .union([
        z.number().finite(),
        z
          .string()
          .regex(/^\d+(\.\d+)?$/)
          .max(32)
          .transform(Number),
      ])
      .pipe(z.number().min(0).max(10_000))
      .optional(),
  })
  .refine(
    (usage) =>
      usage.prompt_tokens_details?.cached_tokens === undefined ||
      usage.prompt_tokens === undefined ||
      usage.prompt_tokens_details.cached_tokens <= usage.prompt_tokens,
  );

// Never copy free-form provider fields (including reasoning) into diagnostics.
const finishReason = z.enum(finishReasons).optional().catch(undefined);
const chunkSchema = z.object({
  error: z.null().optional(),
  choices: z.array(z.object({
    delta: z.object({ content: z.string().nullish() }).nullish(),
    finish_reason: finishReason,
  })).nullish(),
  usage: z.unknown().optional(),
});

const providerError = z.object({
  error: z.object({
    code: z.string().optional(),
    error_class: z.string().optional(),
    type: z.string().optional().catch(undefined),
  }),
});

function unpackUsage(raw: unknown): TokenUsage | undefined {
  if (raw == null) return;
  const result = usageSchema.safeParse(raw);
  if (!result.success) throw new AiFailure('INVALID_PROVIDER_RESPONSE');
  const value = result.data;
  return {
    inputTokens: value.prompt_tokens,
    outputTokens: value.completion_tokens,
    cachedTokens: value.prompt_tokens_details?.cached_tokens,
    confirmedMicros: value.cost === undefined ? undefined : Math.ceil(value.cost * 1_000_000),
  };
}

function decodeJson(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    throw new AiFailure('INVALID_PROVIDER_RESPONSE');
  }
}

async function* readText(response: Response, limit: number) {
  const reader = response.body?.getReader();
  if (!reader) throw new AiFailure('INVALID_PROVIDER_RESPONSE');
  const decoder = new TextDecoder();
  let size = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > limit) throw new AiFailure('INVALID_PROVIDER_RESPONSE');
      yield decoder.decode(value, { stream: true });
    }
    const tail = decoder.decode();
    if (tail) yield tail;
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

async function readJson(response: Response, limit = maxResponseBytes) {
  let text = '';
  for await (const part of readText(response, limit)) text += part;
  return decodeJson(text);
}

function hasBillingEvidence(raw: unknown): boolean {
  if (!raw || typeof raw !== 'object') return false;
  const hasUsage = (value: object) =>
    [
      'usage',
      'cost',
      'choices',
      'output',
      'content',
      'completion',
      'charged',
      'output_tokens',
      'input_tokens',
      'response',
    ].some((k) => k in value);
  return hasUsage(raw) || ('error' in raw && !!raw.error && typeof raw.error === 'object' && hasUsage(raw.error));
}

// InferHub may describe no_capacity with the broader rate_limit class.
// This says nothing about billing or why the offers were unavailable.
function capacityFailure(payload: unknown, error: z.output<typeof providerError>['error'], capped: boolean) {
  const signals = [error.type, error.code, error.error_class];
  if (!signals.includes('no_capacity')) return;
  if (
    hasBillingEvidence(payload) ||
    [error.code, error.error_class].some(
      (value) =>
        value && !['no_capacity', 'rate_limit', 'rate_limit_exceeded', 'capacity_saturated'].includes(value),
    )
  )
    return new AiFailure('INVALID_PROVIDER_RESPONSE');
  return new AiFailure(
    'PROVIDER_SATURATED',
    false,
    'InferHub has no available offers for this model (no_capacity). ' +
      (capped
        ? 'Bid limits can narrow availability. Review pricing in Model Library or try later.'
        : 'No bid limits were sent. Try later or select another model.'),
  );
}

function normalizeError(status: number, errorClass?: string) {
  if (status === 401 || status === 403) return new AiFailure('PROVIDER_AUTH', true);
  if (status === 404 || (status === 400 && errorClass === 'model_not_found'))
    return new AiFailure('PROVIDER_MODEL', true);
  if (
    (status === 429 && errorClass === 'insufficient_quota') ||
    (status === 402 && errorClass !== 'no_provider_under_bid')
  )
    return new AiFailure('PROVIDER_BALANCE', true);
  if (errorClass === 'capacity_saturated') return new AiFailure('PROVIDER_SATURATED', status === 429);
  if (errorClass === 'rate_limit' || errorClass === 'rate_limit_exceeded')
    return new AiFailure('PROVIDER_RATE_LIMITED', status === 429);
  if (status === 429) return new AiFailure('PROVIDER_BUSY', true);
  if (errorClass === 'upstream_timeout') return new AiFailure('AI_TIMEOUT');
  if (status === 400 || status === 422 || errorClass === 'invalid_request' || errorClass === 'content_refused') {
    return new AiFailure('PROVIDER_REJECTED');
  }

  return new AiFailure('PROVIDER_UNAVAILABLE', status === 401 || status === 403);
}

const identifier = z.string().regex(/^[a-zA-Z0-9_.-]{1,128}$/);
export const providerOptions = z.strictObject({
  baseUrl: z
    .string()
    .max(1024)
    .refine((x) => {
      try {
        return !/[?#\\]/.test(x) && endpointUrl(x).href.replace(/\/$/, '') === x;
      } catch {
        return false;
      }
    })
    .optional(),
  defaultModel: z.string().min(1).max(160).optional(),
  organization: identifier.optional(),
  project: identifier.optional(),
  temperature: z.number().min(0).max(2).optional(),
  retries: z.number().int().min(0).max(3).optional(),
  auth: z.enum(['bearer', 'api-key']).optional(),
});
export type ProviderOptions = z.infer<typeof providerOptions>;

export class InferHubProvider implements AiProvider {
  get name() {
    return (
      (
        { inferhub: 'InferHub', openai: 'OpenAI', google: 'Google', anthropic: 'Anthropic' } as Record<
          string,
          string
        >
      )[this.key] ?? 'OpenAI-compatible'
    );
  }
  readonly simulated = false;
  private readonly base: string;
  constructor(
    private readonly token?: string,
    private readonly transport: (url: string, init: RequestInit) => Promise<Response> = fetch,
    readonly key: string = 'inferhub',
    private readonly options: ProviderOptions = {},
  ) {
    if (key.startsWith('custom-')) {
      const url = providerOptions.parse(options).baseUrl;
      if (!url) throw Error('Endpoint required');
      this.base = url;
      this.transport = outbound.providerRequest;
    } else {
      this.base = bases[key as keyof typeof bases];
      if (!Object.hasOwn(bases, key)) throw Error('Unknown provider');
    }
  }
  private headers(): Record<string, string> {
    return {
      ...(this.token &&
        (this.options.auth === 'api-key' ? { 'api-key': this.token } : { Authorization: 'Bearer ' + this.token })),
      ...(this.options.organization && { 'OpenAI-Organization': this.options.organization }),
      ...(this.options.project && { 'OpenAI-Project': this.options.project }),
    };
  }

  get available() {
    return !!this.token;
  }

  private async chat(request: CompletionRequest, stream: boolean, signal: AbortSignal) {
    if (!this.token) throw new AiFailure('PROVIDER_UNAVAILABLE', true);
    if (signal.aborted) throw new AiFailure('AI_CANCELLED', true);
    const { model, messages, structured } = request;
    const body = JSON.stringify({
      model: model.id,
      messages,
      stream,
      temperature: this.options.temperature,
      [model.outputParameter]: model.maxOutputTokens,
      ...(stream && model.streamUsageOption ? { stream_options: { include_usage: true } } : {}),
      ...(structured
        ? {
            response_format: {
              type: 'json_schema',
              json_schema: { name: structured.name, schema: structured.schema, strict: true },
            },
          }
        : {}),
    });
    // Capture the effective limit after model, route and catalog constraints.
    const settings = [
      model.outputParameter + '=' + model.maxOutputTokens,
      'stream=' + stream,
      this.options.temperature !== undefined && 'temperature=' + this.options.temperature,
      stream && model.streamUsageOption && 'stream_options.include_usage=true',
      structured && 'response_format=json_schema',
    ].filter(Boolean).join(' · ');
    const inferhub = this.key === 'inferhub';
    const capped = inferhub && !model.providerPricing;
    const adaptive = capped && model.adaptiveBidding;
    const bids = adaptive ? inferhubBids(model) : [model];
    let tier = 0;
    const expiresAt = Date.now() + model.timeoutMs;
    let capacityRetries = 0;
    for (;;) {
      // Every retry follows an explicit refusal before inference. Keep one deadline and reservation.
      if ((tier || capacityRetries) && request.authorizeRetry) {
        if (signal.aborted || !(await request.authorizeRetry())) throw new AiFailure('AI_CANCELLED', true);
      }
      if (signal.aborted) throw new AiFailure('AI_CANCELLED', true);
      const bid = bids[tier];
      const headers = {
        ...this.headers(),
        'Content-Type': 'application/json',
        ...(capped && {
          'X-InferHub-Strict-Status': '1',
          'X-InferHub-No-Queue': '1',
          'x-max-input-price': (bid.inputMicrosPerMillion / 1_000_000).toFixed(6),
          'x-max-output-price': (bid.outputMicrosPerMillion / 1_000_000).toFixed(6),
        }),
      };
      const started = Date.now();
      const record = (decision: string, status?: number, hint?: string, settings?: string) =>
        request.onExchange?.({
          latency: Date.now() - started,
          status,
          decision,
          ...(hint && { hint }),
          ...(settings && { settings }),
          ...(inferhub && { pricing: !capped ? 'standard' : adaptive ? 'automatic' : 'fixed', stream }),
          bid:
            capped
              ? {
                  inputMicrosPerMillion: bid.inputMicrosPerMillion,
                  outputMicrosPerMillion: bid.outputMicrosPerMillion,
                }
              : undefined,
        });
      let response: Response;
      try {
        response = await this.transport(`${this.base}/chat/completions`, {
          method: 'POST',
          signal,
          redirect: 'error',
          headers,
          body,
        });
      } catch {
        record('interrupted');
        if (signal.aborted) throw signal.reason;
        throw new AiFailure('PROVIDER_UNAVAILABLE');
      }
      if (response.ok) {
        record('accepted', response.status, undefined, inferhub ? settings : undefined);
        if (adaptive) request.onBidAccepted?.(bid);
        return response;
      }
      const payload = await readJson(response, 16384).catch(() => null);
      const result = providerError.safeParse(payload);
      const error = result.success ? result.data.error : undefined;
      const code = error?.code || error?.error_class;
      const conflict = error?.code && error.error_class && error.code !== error.error_class;
      const capacity = inferhub && error && capacityFailure(payload, error, capped);
      if (capacity) {
        record('uncertain', response.status, capacity.adminHint);
        throw capacity;
      }
      // A validation error can be a list of field issues instead of an OpenAI error.
      // HTTP status alone is not evidence of zero charges. Do not retry, rebid or fall back.
      if (response.status === 422 && this.key === 'inferhub') {
        const ambiguous = hasBillingEvidence(payload) || conflict;
        const hint = ambiguous
          ? 'HTTP 422 · Conflicting response or possible usage. Verify the charge before sending again.'
          : validationHint(payload);
        record(ambiguous || !result.success ? 'uncertain' : 'refused', response.status, hint, settings);
        throw new AiFailure(ambiguous ? 'INVALID_PROVIDER_RESPONSE' : 'PROVIDER_REJECTED', false, hint);
      }
      // Never replay a refusal that also carries usage, output, or contradictory instructions.
      if (
        hasBillingEvidence(payload) ||
        conflict ||
        !result.success ||
        (inferhub && !capped && code === 'no_provider_under_bid') ||
        (response.status === 429 && (code === 'no_provider_under_bid' || code === 'upstream_timeout'))
      ) {
        record('uncertain', response.status);
        throw new AiFailure('INVALID_PROVIDER_RESPONSE');
      }
      if (response.status === 402 && code === 'no_provider_under_bid' && !adaptive) {
        record('bid limit', response.status);
        throw new AiFailure('PROVIDER_BID_LIMIT', true);
      }
      if (adaptive && response.status === 402) {
        if (!code) {
          record('uncertain', response.status);
          throw new AiFailure('INVALID_PROVIDER_RESPONSE');
        }
        if (code === 'no_provider_under_bid') {
          record(tier + 1 === bids.length ? 'bid limit' : 'raise bid', response.status);
          if (tier + 1 === bids.length) throw new AiFailure('PROVIDER_BID_LIMIT', true);
          tier++;
          continue;
        }
      }
      // Honor both HTTP forms of Retry-After. Don't retry early when the hint is too long or malformed.
      const hint = response.headers.get('retry-after');
      const waitMs = hint == null ? 2000 : retryAfter(hint);
      const canRetry = inferhub
        ? code === 'capacity_saturated'
        : this.options.retries && code !== 'insufficient_quota';
      const maxWaitMs = inferhub ? 10000 : 3000;
      if (
        response.status === 429 &&
        canRetry &&
        capacityRetries < (this.options.retries ?? 1) &&
        waitMs !== undefined &&
        waitMs <= maxWaitMs &&
        Date.now() + Math.max(100, waitMs) < expiresAt
      ) {
        try {
          record(inferhub && !capped ? 'retry without bid' : 'retry same price', response.status);
          capacityRetries++;
          await delay(Math.max(waitMs, 100), undefined, { signal });
        } catch {
          throw new AiFailure('AI_CANCELLED', true);
        }
        continue;
      }
      const failure = normalizeError(response.status, code);
      if (inferhub && failure.code === 'PROVIDER_RATE_LIMITED' && hint && waitMs !== undefined && waitMs > 0) {
        const advice = `Rate limited. The provider requested a wait of ${Math.ceil(waitMs / 1000)} seconds.`;
        record('refused', response.status, advice);
        throw new AiFailure(failure.code, failure.unbilled, advice);
      }
      record('refused', response.status);
      throw failure;
    }
  }

  // Standard requests can receive errors inside an accepted JSON or SSE response.
  // No error after acceptance authorizes replay, fallback or releasing the hold.
  private checkAcceptedError(json: unknown, request: CompletionRequest) {
    if (this.key !== 'inferhub') return;
    const parsed = providerError.safeParse(json);
    if (!parsed.success) return;
    const error = parsed.data.error;
    const capacity = capacityFailure(json, error, !request.model.providerPricing);
    if (capacity) throw capacity;
    const { code, error_class } = error;
    const failure = normalizeError(0, code || error_class);
    if (
      hasBillingEvidence(json) ||
      (code && error_class && code !== error_class) ||
      failure.code === 'PROVIDER_UNAVAILABLE'
    )
      throw new AiFailure('INVALID_PROVIDER_RESPONSE');
    throw new AiFailure(failure.code);
  }

  async complete(request: CompletionRequest, signal: AbortSignal): Promise<CompletionResponse> {
    return this.readCompletion(await this.chat(request, false, signal), request);
  }

  private async readCompletion(response: Response, request: CompletionRequest): Promise<CompletionResponse> {
    const json = await readJson(response);
    this.checkAcceptedError(json, request);
    const result = z
      .object({
        error: z.null().optional(),
        choices: z.array(z.object({
          message: z.object({ content: z.string().nullable() }),
          finish_reason: finishReason,
        })).min(1),
        usage: z.unknown().optional(),
      })
      .safeParse(json);
    if (!result.success) throw new AiFailure('INVALID_PROVIDER_RESPONSE');
    const choice = result.data.choices[0];
    const text = choice.message.content ?? '';
    if (this.token && text.includes(this.token)) throw new AiFailure('INVALID_PROVIDER_RESPONSE');
    if (choice.finish_reason) request.onFinish?.(choice.finish_reason);
    return { text, usage: unpackUsage(result.data.usage) };
  }

  async *stream(request: CompletionRequest, signal: AbortSignal): AsyncIterable<StreamEvent> {
    const response = await this.chat(request, true, signal);
    const format = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
    if (format === 'application/json' && this.key === 'inferhub') {
      // A gateway can return one complete chat response to a streaming POST.
      // Validate the original response without sending the prompt again.
      const result = await this.readCompletion(response, request);
      if (result.usage) yield { type: 'usage', usage: result.usage };
      if (result.text) yield { type: 'delta', text: result.text };
      return;
    }
    if (format !== 'text/event-stream') {
      await response.body?.cancel().catch(() => {});
      throw new AiFailure('INVALID_PROVIDER_RESPONSE');
    }
    let buffer = '';
    // A compatible gateway might echo a credential across several SSE frames.
    // Retain only a possible matching suffix, releasing ordinary text immediately.
    let pending = '';
    let data: string[] = [];
    for await (const part of readText(response, maxResponseBytes)) {
      buffer += part;
      let end: number;
      while ((end = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, end).replace(/\r$/, '');
        buffer = buffer.slice(end + 1);
        if (line.startsWith('data:')) data.push(line.slice(5).trimStart());
        if (line || !data.length) continue;
        const event = data.join('\n');
        data = [];
        if (event.trim() === '[DONE]') {
          if (pending) yield { type: 'delta', text: pending };
          return;
        }
        const json = decodeJson(event);
        const error = providerError.safeParse(json);
        if (error.success) {
          if (this.key === 'inferhub') {
            const capacity = capacityFailure(json, error.data.error, !request.model.providerPricing);
            if (capacity) throw capacity;
          }
          const { code, error_class } = error.data.error;
          const failure = normalizeError(0, error_class || code);
          // A stream has already started. Even a retryable error cannot establish non-billing.
          throw new AiFailure(failure.code);
        }
        const result = chunkSchema.safeParse(json);
        if (!result.success || (result.data.choices == null && result.data.usage == null)) {
          throw new AiFailure('INVALID_PROVIDER_RESPONSE');
        }
        const choice = result.data.choices?.[0];
        if (choice?.finish_reason) request.onFinish?.(choice.finish_reason);
        const text = choice?.delta?.content;
        if (text) {
          const combined = pending + text;
          if (this.token && combined.includes(this.token)) throw new AiFailure('INVALID_PROVIDER_RESPONSE');
          let start = this.token
            ? combined.indexOf(this.token[0], Math.max(0, combined.length - this.token.length + 1))
            : -1;
          while (this.token && start >= 0 && !this.token.startsWith(combined.slice(start)))
            start = combined.indexOf(this.token[0], start + 1);
          pending = start < 0 ? '' : combined.slice(start);
          const safe = start < 0 ? combined : combined.slice(0, start);
          if (safe) yield { type: 'delta', text: safe };
        }
        const usage = unpackUsage(result.data.usage);
        if (usage) yield { type: 'usage', usage };
      }
    }
    // An explicit terminal marker may be the last bytes before a clean EOF.
    // Never infer completion from token usage, a finish reason or EOF alone.
    if (buffer.startsWith('data:')) data.push(buffer.slice(5).trimStart());
    if (data.join('\n').trim() === '[DONE]') {
      if (pending) yield { type: 'delta', text: pending };
      return;
    }
    throw new AiFailure(
      'INCOMPLETE_PROVIDER_STREAM',
      false,
      'The stream closed without [DONE]. Check the provider or proxy before retrying.',
    );
  }

  async discover(signal: AbortSignal): Promise<CatalogEntry[]> {
    if (this.key === 'anthropic') {
      if (!this.token) throw new AiFailure('PROVIDER_UNAVAILABLE', true);
      const result = await this.transport(bases.anthropic + '/models', {
        signal,
        redirect: 'error',
        headers: { 'x-api-key': this.token, 'anthropic-version': '2023-06-01' },
      });
      if (!result.ok) throw normalizeError(result.status);
      return z
        .object({ data: z.array(z.object({ id: z.string() })) })
        .parse(await readJson(result))
        .data.filter((item) => !this.token || !item.id.includes(this.token));
    }
    const headers = this.token ? this.headers() : undefined;
    for (let attempt = 0; ; attempt++) {
      try {
        const response = await this.transport(`${this.base}/models`, { signal, redirect: 'error', headers });
        if (!response.ok) {
          await response.body?.cancel().catch(() => {});
          throw normalizeError(response.status);
        }
        const raw = await readJson(response);
        const result = z
          .object({
            data: z
              .array(
                z
                  .object({
                    id: z.string().min(1).max(160),
                    pricing: z
                      .object({
                        input_usd_per_million: z.number().nonnegative().max(100000),
                        output_usd_per_million: z.number().nonnegative().max(100000),
                      })
                      .optional()
                      .catch(undefined),
                  })
                  .passthrough(),
              )
              .max(10000),
          })
          .safeParse(raw);
        if (!result.success) throw new AiFailure('INVALID_PROVIDER_RESPONSE');
        return result.data.data
          .filter((item) => !this.token || !item.id.includes(this.token))
          .map((item) => {
            const hints = this.key === 'inferhub' ? catalogHints(item) : undefined;
            return {
              id: item.id,
              ...(item.pricing && { pricing: item.pricing }),
              ...(hints && { hints }),
            };
          });
      } catch (error) {
        if (signal.aborted) throw signal.reason;
        if (error instanceof AiFailure && error.code !== 'PROVIDER_UNAVAILABLE') throw error;
        if (attempt >= (this.options.retries ?? 1)) throw new AiFailure('PROVIDER_UNAVAILABLE', true);
        await delay(200, undefined, { signal });
      }
    }
  }
}

const mockText = [
  '## A little clarity\n\nHere’s a practical starting point. ',
  '**Pick one outcome** you can finish today, then give it a quiet, focused block.\n\n',
  '1. Name the outcome.\n2. Write down the first small action.\n3. Put ten minutes on the clock.\n\n',
  'A tiny checklist is enough.\n\n```text\nToday\n- One thing to finish\n- One thing to leave for later\n```',
].join('');

export class MockProvider implements AiProvider {
  readonly key = 'mock';
  readonly name = 'Local mock';
  readonly simulated = true;
  readonly available = true;

  constructor(private readonly stepMs = 180) {}

  async complete(request: CompletionRequest, signal: AbortSignal) {
    signal.throwIfAborted();
    const evidence = request.messages.at(-1)?.content ?? '';
    const hint = request.messages[0]?.content.match(/Local relationship: (equivalent|different|archive)$/)?.[1];
    const action =
      hint === 'equivalent' ? 'MERGE' : hint === 'different' ? 'UPDATE' : hint === 'archive' ? 'ARCHIVE' : 'CREATE';
    let text = mockText;
    if (request.structured?.name === 'jarvis_memory_decision')
      text = JSON.stringify({ action, confidence: 0.99, evidence });
    else if (request.structured?.name === 'jarvis_plugin_route')
      text = JSON.stringify({ tool: 'lapse.items.upcoming' });
    else if (request.structured?.name === 'jarvis_daily_briefing') {
      const items = JSON.parse(evidence) as { item: number; excerpts: string[] }[];
      text = JSON.stringify({
        items: items.map((row) => ({ item: row.item, excerpt: row.excerpts.at(-1) ?? '' })),
      });
    } else if (request.structured?.name === 'jarvis_interest_recommendations') {
      const { occupation, limit } = JSON.parse(evidence) as { occupation: string; limit: number };
      const recommendations = (
        occupation.includes('backend')
          ? [
              'Backend Development',
              'PostgreSQL',
              'System Design',
              'API Development',
              'Distributed Systems',
              'Node.js',
              'Linux',
            ]
          : occupation.includes('network')
            ? ['Network Security', 'Network Automation', 'Firewall Management']
            : ['IT Governance', 'IT Infrastructure', 'Digital Strategy']
      ).slice(0, limit);
      text = JSON.stringify({ recommendations: recommendations.map((name) => ({ existingTopicId: null, name })) });
    } else if (request.structured?.name === 'jarvis_interest_validation')
      text = JSON.stringify({ result: 'unresolved', existingTopicId: null });
    else if (request.structured?.name === 'jarvis_topic_resolution')
      text = JSON.stringify({ decision: 'ambiguous', topicId: '' });
    else if (request.structured?.name === 'jarvis_topic_expansion') {
      const { name } = JSON.parse(evidence) as { name: string };
      text = JSON.stringify({ description: '', keywords: [], facets: [name], language: 'und' });
    } else if (request.structured?.name === 'jarvis_topic_source_relevance') {
      const { source, evidence: choices } = JSON.parse(evidence) as { source: { id: string }; evidence: string[] };
      text = JSON.stringify({ sourceId: source.id, relevant: false, evidence: choices[0] ?? '' });
    } else if (request.structured?.name === 'jarvis_radar_relevance') {
      const candidates = JSON.parse(evidence) as {
        articleId: string;
        recommendationType: string;
        explanations: string[];
      }[];
      text = JSON.stringify({
        items: candidates.map((item) => ({
          articleId: item.articleId,
          score: item.recommendationType === 'direct' ? 88 : item.recommendationType === 'related' ? 76 : 70,
          recommendationType: item.recommendationType,
          explanation: item.explanations[0],
        })),
      });
    } else if (request.structured) text = JSON.stringify({ summary: 'A little clarity' });
    const usage = {
      inputTokens: request.messages.reduce(
        (count, message) => count + Math.ceil(Buffer.byteLength(message.content) / 4),
        0,
      ),
      outputTokens: Math.ceil(Buffer.byteLength(text) / 4),
      cachedTokens: 0,
    };
    return { text, usage };
  }

  async *stream(request: CompletionRequest, signal: AbortSignal): AsyncIterable<StreamEvent> {
    const result = await this.complete(request, signal);
    const parts = request.structured ? [result.text] : result.text.split(/(?<=\n\n)/);
    for (const text of parts) {
      await delay(this.stepMs, undefined, { signal });
      yield { type: 'delta', text };
    }
    yield { type: 'usage', usage: result.usage };
  }

  async discover(signal: AbortSignal): Promise<CatalogEntry[]> {
    signal.throwIfAborted();
    return [{ id: 'mock/editorial' }];
  }
}
