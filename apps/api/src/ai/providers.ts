import { setTimeout as delay } from 'node:timers/promises';
import { z } from 'zod';
import { AiFailure, type AiProvider, type CompletionRequest, type CompletionResponse, type StreamEvent, type TokenUsage } from './contracts';

// Fixed origins and redirect rejection keep user and managed secrets bound to their vendor.
const bases = { inferhub: 'https://api.inferhub.dev/v1', openai: 'https://api.openai.com/v1',
  google: 'https://generativelanguage.googleapis.com/v1beta/openai', anthropic: 'https://api.anthropic.com/v1' };
const maxResponseBytes = 2 * 1024 * 1024;
const tokenCount = z.number().int().min(0).max(10_000_000);
const usageSchema = z.object({
  prompt_tokens: tokenCount.optional(), completion_tokens: tokenCount.optional(),
  prompt_tokens_details: z.object({ cached_tokens: tokenCount.optional() }).nullish(),
  cost: z.union([z.number().finite(), z.string().regex(/^\d+(\.\d+)?$/).max(32).transform(Number)]).pipe(z.number().min(0).max(10_000)).optional(),
}).refine(usage => usage.prompt_tokens_details?.cached_tokens === undefined ||
  usage.prompt_tokens === undefined || usage.prompt_tokens_details.cached_tokens <= usage.prompt_tokens);

const providerError = z.object({ error: z.object({ code: z.string().optional(), error_class: z.string().optional() }) });

function unpackUsage(raw: unknown): TokenUsage | undefined {
  if (raw == null) return;
  const result = usageSchema.safeParse(raw);
  if (!result.success) throw new AiFailure('INVALID_PROVIDER_RESPONSE');
  const value = result.data;
  return {
    inputTokens: value.prompt_tokens, outputTokens: value.completion_tokens,
    cachedTokens: value.prompt_tokens_details?.cached_tokens,
    confirmedMicros: value.cost === undefined ? undefined : Math.ceil(value.cost * 1_000_000),
  };
}

function decodeJson(raw: string): unknown {
  try { return JSON.parse(raw); }
  catch { throw new AiFailure('INVALID_PROVIDER_RESPONSE'); }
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

function normalizeError(status: number, errorClass?: string) {
  if (status === 429 || errorClass === 'rate_limit') return new AiFailure('PROVIDER_BUSY', status === 429);
  if (errorClass === 'upstream_timeout') return new AiFailure('AI_TIMEOUT');
  if (status === 400 || status === 422 || errorClass === 'invalid_request' || errorClass === 'content_refused') {
    return new AiFailure('PROVIDER_REJECTED');
  }
  if (status === 402 && errorClass === 'no_provider_under_bid') return new AiFailure('PROVIDER_UNAVAILABLE', true);
  return new AiFailure('PROVIDER_UNAVAILABLE', status === 401 || status === 403);
}

export class InferHubProvider implements AiProvider {
  get name() { return { inferhub: 'InferHub', openai: 'OpenAI', google: 'Google', anthropic: 'Anthropic' }[this.key]; }
  readonly simulated = false;

  constructor(private readonly token?: string, private readonly transport: typeof fetch = fetch, readonly key: keyof typeof bases = 'inferhub') {}

  get available() { return !!this.token; }

  private async chat(request: CompletionRequest, stream: boolean, signal: AbortSignal) {
    if (!this.token) throw new AiFailure('PROVIDER_UNAVAILABLE', true);
    if (signal.aborted) throw new AiFailure('AI_CANCELLED', true);
    const { model, messages, structured } = request;
    const body = JSON.stringify({
      model: model.id, messages, stream, [model.outputParameter]: model.maxOutputTokens,
      ...(stream && model.streamUsageOption ? { stream_options: { include_usage: true } } : {}),
      ...(structured ? { response_format: { type: 'json_schema', json_schema: { name: structured.name, schema: structured.schema, strict: true } } } : {}),
    });
    const headers = {
      Authorization: `Bearer ${this.token}`, 'Content-Type': 'application/json',
      ...(this.key === 'inferhub' && { 'X-InferHub-Strict-Status': '1', 'X-InferHub-No-Queue': '1',
      'x-max-input-price': (model.inputMicrosPerMillion / 1_000_000).toFixed(6),
      'x-max-output-price': (model.outputMicrosPerMillion / 1_000_000).toFixed(6) }),
    };
    for (let attempt = 0; ; attempt++) {
      let response: Response;
      try {
        response = await this.transport(`${bases[this.key]}/chat/completions`, { method: 'POST', signal, redirect: 'error', headers, body });
      } catch {
        if (signal.aborted) throw signal.reason;
        throw new AiFailure('PROVIDER_UNAVAILABLE');
      }
      if (response.ok) return response;
      const result = providerError.safeParse(await readJson(response, 16384).catch(() => null));
      const error = result.success ? result.data.error : undefined;
      const wait = Number(response.headers.get('retry-after') ?? '2');
      if (attempt === 0 && response.status === 429 && error?.code === 'capacity_saturated' && wait >= 0 && wait <= 3) {
        try { await delay(Math.max(wait, 0.1) * 1000, undefined, { signal }); }
        catch { throw new AiFailure('AI_CANCELLED', true); }
        continue;
      }
      throw normalizeError(response.status, error?.code === 'no_provider_under_bid' ? error.code : error?.error_class);
    }
  }

  async complete(request: CompletionRequest, signal: AbortSignal): Promise<CompletionResponse> {
    const json = await readJson(await this.chat(request, false, signal));
    const result = z.object({
      choices: z.array(z.object({ message: z.object({ content: z.string() }) })).min(1),
      usage: z.unknown().optional(),
    }).safeParse(json);
    if (!result.success) throw new AiFailure('INVALID_PROVIDER_RESPONSE');
    return { text: result.data.choices[0].message.content, usage: unpackUsage(result.data.usage) };
  }

  async *stream(request: CompletionRequest, signal: AbortSignal): AsyncIterable<StreamEvent> {
    const response = await this.chat(request, true, signal);
    if (!response.headers.get('content-type')?.includes('text/event-stream')) {
      await response.body?.cancel().catch(() => {});
      throw new AiFailure('INVALID_PROVIDER_RESPONSE');
    }
    let buffer = '';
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
        if (event.trim() === '[DONE]') return;
        const json = decodeJson(event);
        const error = providerError.safeParse(json);
        if (error.success) throw normalizeError(0, error.data.error.error_class);
        const result = z.object({
          choices: z.array(z.object({ delta: z.object({ content: z.string().nullish() }).optional() })).optional(),
          usage: z.unknown().optional(),
        }).safeParse(json);
        if (!result.success || (result.data.choices === undefined && result.data.usage == null)) {
          throw new AiFailure('INVALID_PROVIDER_RESPONSE');
        }
        const text = result.data.choices?.[0]?.delta?.content;
        if (text) yield { type: 'delta', text };
        const usage = unpackUsage(result.data.usage);
        if (usage) yield { type: 'usage', usage };
      }
    }
    throw new AiFailure('INVALID_PROVIDER_RESPONSE');
  }

  async discover(signal: AbortSignal) {
    if (this.key === 'anthropic') {
      if (!this.token) throw new AiFailure('PROVIDER_UNAVAILABLE', true);
      const result = await this.transport(bases.anthropic + '/models', { signal, redirect: 'error',
        headers: { 'x-api-key': this.token, 'anthropic-version': '2023-06-01' } });
      if (!result.ok) throw new AiFailure('PROVIDER_UNAVAILABLE', true);
      return z.object({ data: z.array(z.object({ id: z.string() })) }).parse(await readJson(result)).data;
    }
    const headers = this.token ? { Authorization: `Bearer ${this.token}` } : undefined;
    for (let attempt = 0; ; attempt++) {
      try {
        const response = await this.transport(`${bases[this.key]}/models`, { signal, redirect: 'error', headers });
        if (!response.ok) {
          await response.body?.cancel().catch(() => {});
          throw normalizeError(response.status);
        }
        const result = z.object({ data: z.array(z.object({ id: z.string().min(1).max(160) })).max(10000) })
          .safeParse(await readJson(response));
        if (!result.success) throw new AiFailure('INVALID_PROVIDER_RESPONSE');
        return result.data.data;
      } catch (error) {
        if (signal.aborted) throw signal.reason;
        if (attempt || (error instanceof AiFailure && error.code !== 'PROVIDER_UNAVAILABLE')) throw new AiFailure('PROVIDER_UNAVAILABLE', true);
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
    const action = hint === 'equivalent' ? 'MERGE' : hint === 'different' ? 'UPDATE' : hint === 'archive' ? 'ARCHIVE' : 'CREATE';
    let text = mockText;
    if (request.structured?.name === 'jarvis_memory_decision') text = JSON.stringify({ action, confidence: 0.99, evidence });
    else if (request.structured?.name === 'jarvis_plugin_route') text = JSON.stringify({ tool: 'lapse.items.upcoming' });
    else if (request.structured?.name === 'jarvis_daily_briefing') {
      const items = JSON.parse(evidence) as { item: number; excerpts: string[] }[];
      text = JSON.stringify({ items: items.map(row => ({ item: row.item, excerpt: row.excerpts.at(-1) ?? '' })) });
    }
    else if (request.structured?.name === 'jarvis_interest_recommendations') {
      const { occupation, limit } = JSON.parse(evidence) as { occupation: string; limit: number };
      const recommendations = (occupation.includes('backend')
        ? ['Backend Development', 'PostgreSQL', 'System Design', 'API Development', 'Distributed Systems', 'Node.js', 'Linux']
        : occupation.includes('network') ? ['Network Security', 'Network Automation', 'Firewall Management']
          : ['IT Governance', 'IT Infrastructure', 'Digital Strategy']).slice(0, limit);
      text = JSON.stringify({ recommendations: recommendations.map(name => ({ existingTopicId: null, name })) });
    }
    else if (request.structured?.name === 'jarvis_interest_validation') text = JSON.stringify({ result: 'unresolved', existingTopicId: null });
    else if (request.structured?.name === 'jarvis_topic_resolution') text = JSON.stringify({ decision: 'ambiguous', topicId: '' });
    else if (request.structured?.name === 'jarvis_topic_expansion') {
      const { name } = JSON.parse(evidence) as { name: string };
      text = JSON.stringify({ description: '', keywords: [], facets: [name], language: 'und' });
    } else if (request.structured?.name === 'jarvis_topic_source_relevance') {
      const { source, evidence: choices } = JSON.parse(evidence) as { source: { id: string }; evidence: string[] };
      text = JSON.stringify({ sourceId: source.id, relevant: false, evidence: choices[0] ?? '' });
    }
    else if (request.structured?.name === 'jarvis_radar_relevance') {
      const candidates = JSON.parse(evidence) as { articleId: string; recommendationType: string; explanations: string[] }[];
      text = JSON.stringify({ items: candidates.map(item => ({
        articleId: item.articleId, score: item.recommendationType === 'direct' ? 88 : item.recommendationType === 'related' ? 76 : 70,
        recommendationType: item.recommendationType, explanation: item.explanations[0],
      })) });
    } else if (request.structured) text = JSON.stringify({ summary: 'A little clarity' });
    const usage = {
      inputTokens: request.messages.reduce((count, message) => count + Math.ceil(Buffer.byteLength(message.content) / 4), 0),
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

  async discover(signal: AbortSignal) {
    signal.throwIfAborted();
    return [{ id: 'mock/editorial' }];
  }
}
