import { Inject, Injectable, OnModuleInit } from '@nestjs/common';
import type { Knex } from 'knex';
import { CONFIG, DB, type Config } from '../config';
import { type Purpose } from './config';
import { AiFailure, type AiProvider, type Message, type StructuredOutput, type TokenUsage } from './contracts';
import { AiLedger, type Outcome } from './ledger';
import { InferHubProvider, MockProvider } from './providers';

export const AI_PROVIDER_OVERRIDE = Symbol('AI_PROVIDER_OVERRIDE');

type EngineInput = { userId: string; requestId: string; purpose: Purpose; messages: Message[]; structured?: StructuredOutput };
const system: Message = {
  role: 'system',
  content: 'You are JARVIS, a thoughtful assistant. Be useful, concise, and honest about uncertainty. Format readable answers in Markdown when useful.',
};

@Injectable()
export class BrainService implements OnModuleInit {
  private readonly provider?: AiProvider;
  private readonly ledger: AiLedger;

  constructor(@Inject(DB) private readonly db: Knex, @Inject(CONFIG) private readonly config: Config,
    @Inject(AI_PROVIDER_OVERRIDE) override: AiProvider | null) {
    const { mode, key } = config.ai;
    this.provider = override ?? (mode === 'mock' ? new MockProvider() : mode === 'inferhub' ? new InferHubProvider(key) : undefined);
    this.ledger = new AiLedger(db, config.ai);
  }

  async onModuleInit() {
    if (this.provider) await this.ledger.syncCatalog(this.provider, this.config.ai.models);
  }

  metadata() {
    const { ai } = this.config;
    const route = ai.routes.assistant_chat;
    const provider = this.provider;
    return {
      mode: ai.mode,
      available: !!provider?.available && !!route,
      provider: provider ? { name: provider.name, simulated: provider.simulated } : null,
      activeModel: route ?? null,
      models: ai.models.filter(model => model.enabled).map(model => ({
        id: model.id, name: model.name, streaming: model.streaming, structuredOutput: model.structuredOutput,
        maxInputTokens: model.maxInputTokens, maxOutputTokens: model.maxOutputTokens,
      })),
    };
  }

  usage(userId: string) {
    return this.ledger.summary(userId);
  }

  async chat(userId: string, requestId: string, messages: Message[], signal: AbortSignal) {
    // The only personal setting used here determines whether older chat turns can leave the device.
    const row = await this.db<{ user_id: string; privacy: { personalization?: boolean } }>('jarvis_preferences').where({ user_id: userId }).first('privacy');
    const context = row?.privacy.personalization === false ? messages.slice(-1) : messages;
    return this.prepare({ userId, requestId, purpose: 'assistant_chat', messages: [system, ...context] }, true, signal);
  }

  async complete(input: EngineInput, signal: AbortSignal) {
    const run = await this.prepare(input, false, signal);
    return run.execute();
  }

  private async prepare(input: EngineInput, streaming: boolean, signal: AbortSignal) {
    const provider = this.provider;
    const { ai } = this.config;
    const model = ai.models.find(model => model.enabled && model.id === ai.routes[input.purpose]);
    if (!provider?.available || !model) throw new AiFailure('PROVIDER_UNAVAILABLE', true);
    if ((streaming && !model.streaming) || (input.structured && !model.structuredOutput)) {
      throw new AiFailure('MODEL_CAPABILITY', true);
    }
    const schemaBytes = input.structured ? Buffer.byteLength(JSON.stringify(input.structured.schema)) + 32 : 0;
    const inputBound = 32 + schemaBytes + input.messages.reduce((sum, message) => sum + Buffer.byteLength(message.content) + 16, 0);
    if (!input.messages.length || inputBound > model.maxInputTokens) throw new AiFailure('INPUT_LIMIT', true);
    if (signal.aborted) throw new AiFailure('AI_CANCELLED', true);
    const reservation = await this.ledger.reserve(input.userId, input.requestId, input.purpose, provider, model);
    const request = { model, messages: input.messages, structured: input.structured };
    const deadline = AbortSignal.timeout(model.timeoutMs);
    const combined = AbortSignal.any([signal, deadline]);

    return {
      execute: async (delta?: (text: string, signal: AbortSignal) => Promise<void>) => {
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
          dispatched = true;
          if (streaming) {
            for await (const event of provider.stream(request, combined)) {
              combined.throwIfAborted();
              if (event.type === 'usage') {
                usage = { ...usage, ...Object.fromEntries(Object.entries(event.usage).filter(([, value]) => value !== undefined)) };
                continue;
              }
              append(event.text);
              if (delta) await delta(event.text, combined);
            }
          } else {
            const result = await provider.complete(request, combined);
            usage = result.usage;
            append(result.text);
          }
          combined.throwIfAborted();
          if (!text.trim() || (usage?.inputTokens ?? 0) > model.maxInputTokens ||
            (usage?.outputTokens ?? 0) > model.maxOutputTokens) throw new AiFailure('INVALID_PROVIDER_RESPONSE');
          if (input.structured) {
            try {
              structured = JSON.parse(text);
              if (!input.structured.validate(structured)) throw new Error();
            } catch { throw new AiFailure('INVALID_PROVIDER_RESPONSE'); }
          }
        } catch (error) {
          const unbilled = !dispatched || (error instanceof AiFailure && error.unbilled && !text);
          if (signal.aborted) failure = new AiFailure('AI_CANCELLED', unbilled);
          else if (deadline.aborted) failure = new AiFailure('AI_TIMEOUT', unbilled);
          else if (error instanceof AiFailure) failure = error;
          else failure = new AiFailure('PROVIDER_UNAVAILABLE', unbilled);
          outcome = failure.code === 'AI_CANCELLED' ? 'cancelled' : failure.code === 'AI_TIMEOUT' ? 'timed_out' : 'failed';
        }
        const accounting = await this.ledger.settle(reservation.id, reservation.reserved, reservation.minimum, model, outcome, usage, failure);
        if (failure) throw failure;
        return { text, structured, usage: accounting };
      },
    };
  }
}
