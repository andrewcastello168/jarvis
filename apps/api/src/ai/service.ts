import { randomUUID } from 'node:crypto';
import { nextModel } from './routing.js';
import type { Target } from '../admin/runtime.js';
import { Inject, Injectable, OnModuleInit } from '@nestjs/common';
import type { Knex } from 'knex';
import { CONFIG, DB, type Config } from '../config.js';
import { managedProvider, refreshManagement } from '../admin/runtime.js';
import { type Purpose } from './config.js';
import type { CatalogHints } from './inferhub.js';
import type { Bid } from './bids.js';
import {
  AiFailure,
  type Exchange,
  type FinishReason,
  type AiProvider,
  type Message,
  type StructuredOutput,
  type TokenUsage,
} from './contracts.js';
import { AiLedger, type Outcome } from './ledger.js';
import { InferHubProvider, MockProvider } from './providers.js';

export const AI_PROVIDER_OVERRIDE = Symbol('AI_PROVIDER_OVERRIDE');

type EngineInput = {
  userId: string;
  requestId: string;
  purpose: Purpose;
  probeRoute?: Purpose | 'default';
  probeVersion?: number;
  previous?: { id: string; attempt: number; reason: string; version: number };
  messages: Message[];
  structured?: StructuredOutput;
  authorize?: () => Promise<boolean>;
};
@Injectable()
export class BrainService implements OnModuleInit {
  private readonly provider?: AiProvider;
  private readonly ledger: AiLedger;

  constructor(
    @Inject(DB) private readonly db: Knex,
    @Inject(CONFIG) private readonly config: Config,
    @Inject(AI_PROVIDER_OVERRIDE) override: AiProvider | null,
  ) {
    const { mode, key } = config.ai;
    this.provider =
      override ??
      (mode === 'mock' ? new MockProvider() : mode === 'inferhub' ? new InferHubProvider(key) : undefined);
    this.ledger = new AiLedger(db, config.ai);
  }

  async onModuleInit() {
    if (this.provider) await this.ledger.syncCatalog(this.provider, this.config.ai.models);
    if (this.config.management.available) await refreshManagement(this.db, this.config);
  }

  metadata() {
    const { ai } = this.config;
    const route = this.route('assistant_chat')?.id;
    const selected = this.selected('assistant_chat');
    const provider = selected ? { name: selected.name, simulated: false, available: true } : this.provider;
    return {
      mode: selected?.provider ?? ai.mode,
      available: !!provider?.available && !!route,
      provider: provider ? { name: provider.name, simulated: provider.simulated } : null,
      activeModel: route ?? null,
      models: (selected
        ? this.config.management.models.filter((row) => row.provider === selected.provider).map((row) => row.model)
        : ai.models
      )
        .filter((model) => model.enabled)
        .map((model) => ({
          id: model.id,
          name: model.name,
          streaming: model.streaming,
          structuredOutput: model.structuredOutput,
          maxInputTokens: model.maxInputTokens,
          maxOutputTokens: model.maxOutputTokens,
        })),
    };
  }

  usage(userId: string) {
    return this.ledger.summary(userId, this.config.management.available);
  }

  private override(purpose: Purpose | 'default') {
    const { routes } = this.config.management;
    return routes[purpose] ?? routes.default;
  }

  private selected(purpose: Purpose | 'default') {
    const route = this.override(purpose);
    if (!route || route === 'off') return;
    return this.config.management.models.find(
      (row) => row.provider === route.provider && row.model.id === route.model,
    );
  }

  route(purpose: Purpose) {
    if (this.override(purpose)) return this.selected(purpose)?.model;
    if (this.provider?.key === 'inferhub' && this.config.management.available) {
      return this.config.management.models.find(
        (row) => row.provider === 'inferhub' && row.model.id === this.config.ai.routes[purpose],
      )?.model;
    }
    return this.config.ai.models.find((model) => model.enabled && model.id === this.config.ai.routes[purpose]);
  }

  canRun(purpose: Purpose) {
    return !!this.route(purpose) && (!!this.selected(purpose) || !!this.provider?.available);
  }

  async permitted(userId: string, purpose: Purpose) {
    if (!this.config.management.available) return true;
    const user = await this.db('jarvis_users')
      .where({ id: userId, status: 'active' })
      .first('ai_access', 'personal_provider', 'personal_key');
    const vendor = this.selected(purpose)?.provider ?? this.provider?.key;
    return (
      user?.ai_access === 'managed' ||
      (user?.ai_access === 'byok' &&
        this.config.management.allowByok &&
        !!user.personal_key &&
        user.personal_provider === vendor)
    );
  }

  async accountMetadata(userId: string) {
    const info = this.metadata();
    if (!this.config.management.available) return info;
    const row = await this.db('jarvis_users')
      .where({ id: userId })
      .first('ai_access', 'personal_provider', 'personal_key', 'ai_requests', 'ai_tokens');
    const managed =
      row.ai_access === 'managed'
        ? await this.db('jarvis_token_usage')
            .where({ user_id: userId, access_mode: 'managed' })
            .whereRaw("created_at >= date_trunc('day', now() at time zone 'UTC') at time zone 'UTC'")
            .first(this.db.raw('count(*) as requests, coalesce(sum(input_tokens+output_tokens),0) as tokens'))
        : undefined;
    const provider = this.selected('assistant_chat')?.provider ?? this.provider?.key;
    const allowed =
      row.ai_access === 'managed' ||
      (row.ai_access === 'byok' &&
        this.config.management.allowByok &&
        !!row.personal_key &&
        row.personal_provider === provider);
    return {
      ...info,
      available: info.available && allowed,
      access: row.ai_access,
      ...(managed && {
        daily: {
          requests: Number(managed.requests),
          tokens: Number(managed.tokens),
          requestLimit: row.ai_requests,
          tokenLimit: row.ai_tokens,
        },
      }),
      personalProvider: row.personal_provider,
      allowByok: this.config.management.allowByok,
      hasKey: !!row.personal_key,
      providers: [
        ...new Set(
          this.config.management.models.map((model) => model.provider).filter((id) => !id.startsWith('custom-')),
        ),
      ],
    };
  }

  chat(userId: string, requestId: string, messages: Message[], signal: AbortSignal) {
    return this.prepare({ userId, requestId, purpose: 'assistant_chat', messages }, true, signal);
  }

  async complete(input: EngineInput, signal: AbortSignal) {
    const run = await this.prepare(input, false, signal);
    return { ...(await run.execute()), model: run.model };
  }

  async probe(
    userId: string,
    requestId: string,
    target: Target | Purpose | 'default',
    prompt: string,
    signal = AbortSignal.timeout(120000),
    probeVersion?: number,
  ) {
    const run = await this.prepare(
      {
        userId,
        requestId,
        purpose: 'provider_probe',
        probeVersion,
        probeRoute: typeof target === 'string' ? target : undefined,
        messages: [{ role: 'user', content: prompt }],
      },
      false,
      signal,
      typeof target === 'string' ? undefined : target,
    );
    return { requestId, traceId: run.traceId, model: run.model, ...(await run.execute()) };
  }

  private async prepare(input: EngineInput, streaming: boolean, signal: AbortSignal, forced?: Target) {
    if (this.config.management.available) await refreshManagement(this.db, this.config);
    const purpose = input.probeRoute ?? input.purpose;
    // An individual probe has no route and can never fall through to global defaults.
    const route = purpose === 'provider_probe' ? undefined : this.override(purpose);
    const policyVersion = this.config.management.version;
    if (input.probeVersion !== undefined && input.probeVersion !== policyVersion)
      throw new AiFailure('AI_CANCELLED', true);
    if (input.previous && input.previous.version !== this.config.management.version)
      throw new AiFailure('AI_CANCELLED', true);
    const params = route && route !== 'off' ? route : undefined;
    const selected = forced
      ? this.config.management.models.find(
          (row) => row.provider === forced.provider && row.model.id === forced.model,
        )
      : this.selected(purpose);
    const base = forced ? selected?.model : purpose === 'default' ? selected?.model : this.route(purpose);
    const model = base && {
      ...base,
      timeoutMs: Math.min(base.timeoutMs, params?.timeoutMs ?? base.timeoutMs),
      maxOutputTokens: Math.min(base.maxOutputTokens, params?.maxOutputTokens ?? base.maxOutputTokens),
    };
    let provider = this.provider;
    let catalogPrice: { input: number; output: number } | undefined;
    let access: string | undefined;
    let personalKey: string | undefined;
    if (this.config.management.available) {
      const user = await this.db('jarvis_users')
        .where({ id: input.userId, status: 'active' })
        .first('ai_access', 'personal_provider', 'personal_key');
      if (!user || user.ai_access === 'disabled') throw new AiFailure('PROVIDER_UNAVAILABLE', true);
      access = user.ai_access;
      if ((input.previous || input.purpose === 'provider_probe') && access !== 'managed')
        throw new AiFailure('PROVIDER_UNAVAILABLE', true);
      const vendor = selected?.provider ?? provider?.key;
      const managed =
        selected ??
        this.config.management.models.find((row) => row.provider === vendor && row.model.id === model?.id);
      // Use only the exact ID on the current managed account. The snapshot changes on
      // refresh independently of the routing version, so resolve it before each reservation.
      let hints: CatalogHints | undefined;
      if (access === 'managed' && vendor === 'inferhub' && model) {
        const entry = await this.db('jarvis_providers as p')
          .crossJoin(this.db.raw('lateral jsonb_array_elements(p.catalog) as item'))
          .where('p.key', vendor)
          .whereRaw("item->>'id' = ?", [model.id])
          .first(this.db.raw("item->'hints' as hints, item->'price' as price"));
        hints = entry?.hints;
        catalogPrice = entry?.price;
        if (hints?.output && hints.output !== 'text')
          throw new AiFailure(
            'MODEL_CAPABILITY',
            true,
            'The catalog lists non-text output. Choose a text chat model.',
          );
        if (hints?.outputLimit) model.maxOutputTokens = Math.min(model.maxOutputTokens, hints.outputLimit);
        if (hints?.inputLimit) model.maxInputTokens = Math.min(model.maxInputTokens, hints.inputLimit);
        if (hints?.outputParameter) model.outputParameter = hints.outputParameter;
      }
      try {
        if (access === 'byok') {
          if (
            !this.config.management.allowByok ||
            !user.personal_key ||
            !vendor ||
            user.personal_provider !== vendor
          )
            throw Error();
          personalKey = user.personal_key;
          provider = managedProvider(this.config, vendor, user.personal_key, input.userId);
        } else if (managed)
          provider = managedProvider(this.config, managed.provider, managed.credential, undefined, {
            ...managed.options,
            temperature: hints?.omitTemperature
              ? undefined
              : (params?.temperature ?? managed.options?.temperature),
          });
      } catch {
        throw new AiFailure('PROVIDER_UNAVAILABLE', true);
      }
    }
    if (!provider?.available || !model) throw new AiFailure('PROVIDER_UNAVAILABLE', true);
    if (input.structured && !model.structuredOutput) {
      throw new AiFailure('MODEL_CAPABILITY', true);
    }
    const schemaBytes = input.structured ? Buffer.byteLength(JSON.stringify(input.structured.schema)) + 32 : 0;
    const inputBound =
      32 + schemaBytes + input.messages.reduce((sum, message) => sum + Buffer.byteLength(message.content) + 16, 0);
    if (!input.messages.length || inputBound > model.maxInputTokens) throw new AiFailure('INPUT_LIMIT', true);
    if (signal.aborted) throw new AiFailure('AI_CANCELLED', true);
    if (policyVersion !== this.config.management.version) throw new AiFailure('AI_CANCELLED', true);
    const trace = {
      id: input.previous?.id ?? randomUUID(),
      attempt: (input.previous?.attempt ?? 0) + 1,
      reason: input.previous?.reason,
      probeRoute: input.probeRoute,
    };
    const reservation = await this.ledger.reserve(
      input.userId,
      input.requestId,
      input.purpose,
      provider,
      model,
      access,
      access ? trace : undefined,
      catalogPrice,
    );
    const exchanges: Exchange[] = [];
    let acceptedBid: Bid | undefined;
    let finish: FinishReason | undefined;
    const request = {
      model,
      messages: input.messages,
      structured: input.structured,
      onExchange: (entry: Exchange) => {
        exchanges.push(entry);
      },
      onFinish: (reason: FinishReason) => {
        finish = reason;
        const last = exchanges.at(-1);
        if (last?.decision === 'accepted') last.finish = reason;
      },
      onBidAccepted: (bid: Bid) => {
        acceptedBid = bid;
      },
      authorizeRetry: async () => {
        if (this.config.management.available) {
          await refreshManagement(this.db, this.config);
          if (policyVersion !== this.config.management.version) return false;
          const current = await this.db('jarvis_users')
            .where({ id: input.userId, status: 'active', ai_access: access })
            .first('personal_key', 'personal_provider');
          if (
            !current ||
            (access === 'byok' &&
              (current.personal_key !== personalKey || current.personal_provider !== provider.key))
          )
            return false;
        }
        return !input.authorize || input.authorize();
      },
    };
    const deadline = AbortSignal.timeout(model.timeoutMs);
    // Explicit route deadlines span the whole chain. A model can still time out earlier.
    const chainSignal =
      params?.timeoutMs && !input.previous
        ? AbortSignal.any([signal, AbortSignal.timeout(params.timeoutMs)])
        : signal;
    const combined = AbortSignal.any([chainSignal, deadline]);

    const identity = { provider: provider.key, id: model.id };
    let executed = false;
    return {
      traceId: trace.id,
      model: identity,
      execute: async (
        delta?: (text: string, signal: AbortSignal) => Promise<void>,
      ): Promise<{ text: string; structured: unknown; usage: Awaited<ReturnType<AiLedger['settle']>> }> => {
        if (executed) throw new AiFailure('AI_DUPLICATE_REQUEST', true);
        executed = true;
        let usage: TokenUsage | undefined;
        let text = '';
        let bytes = 0;
        let structured: unknown;
        let failure: AiFailure | undefined;
        let outcome: Outcome = 'completed';
        let dispatched = false;
        const append = (part: string) => {
          bytes += Buffer.byteLength(part);
          if (bytes > model.maxOutputTokens * 16) throw new AiFailure('INVALID_PROVIDER_RESPONSE');
          text += part;
        };
        try {
          combined.throwIfAborted();
          if (input.previous ? !(await request.authorizeRetry()) : input.authorize && !(await input.authorize()))
            throw new AiFailure('AI_CANCELLED', true);
          combined.throwIfAborted();
          dispatched = true;
          // Admin returns one result, but consumes the same InferHub stream as chat.
          const streamProbe = input.purpose === 'provider_probe' && provider.key === 'inferhub';
          if ((streaming || streamProbe) && model.streaming) {
            for await (const event of provider.stream(request, combined)) {
              combined.throwIfAborted();
              if (event.type === 'usage') {
                usage = {
                  ...usage,
                  ...Object.fromEntries(Object.entries(event.usage).filter(([, value]) => value !== undefined)),
                };
                continue;
              }
              append(event.text);
              if (delta) await delta(event.text, combined);
            }
          } else {
            const result = await provider.complete(request, combined);
            usage = result.usage;
            append(result.text);
            combined.throwIfAborted();
            if (delta && streaming) await delta(result.text, combined);
          }
          combined.throwIfAborted();
          if (
            (usage?.inputTokens ?? 0) > model.maxInputTokens ||
            (usage?.outputTokens ?? 0) > model.maxOutputTokens
          )
            throw new AiFailure('INVALID_PROVIDER_RESPONSE', false, 'Reported usage exceeds the effective token limits.');
          if (!text.trim()) {
            if (finish === 'content_filter') throw new AiFailure('PROVIDER_REJECTED');
            if (finish === 'length')
              throw new AiFailure(
                'OUTPUT_LIMIT_REACHED',
                false,
                'The provider reported a length limit without visible text. Check Max output tokens in Model Library and the saved route.',
              );
            const full = usage?.outputTokens === model.maxOutputTokens;
            throw new AiFailure(
              'EMPTY_PROVIDER_RESPONSE',
              false,
              full
                ? 'No visible text. The reported output count matches the configured limit. Check Max output tokens in Model Library and the saved route.'
                : 'No visible reply text. Check that the selected model supports text chat.',
            );
          }
          if (input.structured) {
            try {
              structured = JSON.parse(text);
              if (!input.structured.validate(structured)) throw new Error();
            } catch {
              throw new AiFailure('INVALID_PROVIDER_RESPONSE');
            }
          }
        } catch (error) {
          const unbilled = !dispatched || (error instanceof AiFailure && error.unbilled && !text);
          if (signal.aborted && signal.reason?.name !== 'TimeoutError')
            failure = new AiFailure('AI_CANCELLED', unbilled);
          else if (deadline.aborted || chainSignal.aborted) failure = new AiFailure('AI_TIMEOUT', unbilled);
          else if (error instanceof AiFailure) failure = error;
          else failure = new AiFailure('PROVIDER_UNAVAILABLE', unbilled);
          outcome =
            failure.code === 'AI_CANCELLED' ? 'cancelled' : failure.code === 'AI_TIMEOUT' ? 'timed_out' : 'failed';
        }
        const last = exchanges.at(-1);
        if (failure?.adminHint && last?.decision === 'accepted') last.hint = failure.adminHint;
        const accounting = await this.ledger.settle(
          reservation.id,
          reservation.reserved,
          reservation.minimum,
          acceptedBid ? { ...model, ...acceptedBid } : model,
          outcome,
          usage,
          failure,
          access ? exchanges : undefined,
        );
        // All attempts share the initial deadline. Never redirect personal credentials.
        if (failure) failure.traceId = trace.id;
        const next = failure && params && nextModel(params, trace.attempt, failure);
        if (
          params &&
          failure &&
          next &&
          !usage &&
          !text &&
          accounting.costKind === 'none' &&
          access === 'managed' &&
          !combined.aborted &&
          this.override(purpose) === route
        ) {
          if (!(await request.authorizeRetry())) throw failure;
          const attempt = await this.prepare(
            {
              ...input,
              requestId: randomUUID(),
              previous: { ...trace, version: policyVersion, reason: failure.code },
            },
            streaming,
            params.timeoutMs ? chainSignal : combined,
            next,
          ).catch((error: unknown) => {
            // Admission for the next model can fail before it receives its own ledger row.
            if (error instanceof AiFailure) error.traceId = trace.id;
            throw error;
          });
          try {
            return await attempt.execute(delta);
          } finally {
            Object.assign(identity, attempt.model);
          }
        }
        if (failure) throw failure;
        return { text, structured, usage: accounting };
      },
    };
  }
}
