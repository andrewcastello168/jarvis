import { Inject, Injectable, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { Knex } from 'knex';
import { AiFailure } from '../ai/contracts.js';
import { BrainService } from '../ai/service.js';
import { CONFIG, DB, type Config } from '../config.js';
import { eligibleMemory, extractionOutput, suppressedEvidence } from './extraction-policy.js';
import { MemoryService, validateDecision } from './memories.js';
import { cutoff, lockOwner, privacyFor, type MessageRow } from './types.js';

@Injectable()
export class MemoryWorker implements OnModuleInit, OnModuleDestroy {
  private timer?: ReturnType<typeof setInterval>;
  private active?: { owner: string; control: AbortController };
  private tick?: Promise<void>;
  private closing = false;

  constructor(
    @Inject(DB) private readonly db: Knex,
    @Inject(CONFIG) private readonly config: Config,
    private readonly brain: BrainService,
    private readonly memories: MemoryService,
  ) {}

  onModuleInit() {
    if (this.config.serverless) return;
    this.timer = setInterval(() => {
      if (this.tick || this.closing || !this.brain.canRun('memory_extraction')) return;
      this.tick = this.processOne()
        .catch(() => {
          /* Recovered by the durable lease. No private data is logged. */
        })
        .finally(() => {
          this.tick = undefined;
        });
    }, 1500);
    this.timer.unref();
  }

  async onModuleDestroy() {
    this.closing = true;
    clearInterval(this.timer);
    this.active?.control.abort();
    await this.tick;
  }

  async yieldToChat(userId: string) {
    if (!this.active || (this.active.owner !== userId && this.config.ai.appConcurrency > 1)) return;
    this.active.control.abort();
    if (this.tick) await Promise.race([this.tick, new Promise<void>((resolve) => setTimeout(resolve, 700))]);
  }

  private async claim() {
    return this.db.transaction(async (tx) => {
      const now = new Date();
      const messages = () => tx<MessageRow>('jarvis_messages');
      await messages()
        .where({ extraction_state: 'processing' })
        .where('extraction_after', '<=', now)
        .update({ extraction_state: 'skipped', extraction_after: null });
      const candidate = await messages()
        .where({ extraction_state: 'pending' })
        .where('extraction_after', '<=', now)
        .orderBy('extraction_after')
        .orderBy('id')
        .forUpdate()
        .skipLocked()
        .first();
      if (!candidate) return;
      if (Date.now() - +candidate.created_at > 86_400_000) {
        await messages().where({ id: candidate.id }).update({ extraction_state: 'skipped', extraction_after: null });
        return;
      }
      const requestId = candidate.extraction_request_id ?? randomUUID();
      const [row] = await messages()
        .where({ id: candidate.id })
        .update({
          extraction_state: 'processing',
          extraction_request_id: requestId,
          extraction_attempts: candidate.extraction_attempts + 1,
          extraction_after: new Date(+now + 20000),
        })
        .returning('*');
      return row;
    });
  }

  async runHosted(signal: AbortSignal) {
    if (
      !this.config.serverless ||
      !this.brain.canRun('memory_extraction') ||
      this.closing ||
      this.tick ||
      signal.aborted
    )
      return;
    this.tick = this.processOne(signal).finally(() => {
      this.tick = undefined;
    });
    await this.tick;
  }

  private async processOne(parent?: AbortSignal) {
    const source = await this.claim();
    if (!source) return;
    const key = {
      id: source.id,
      user_id: source.user_id,
      extraction_state: 'processing',
      extraction_request_id: source.extraction_request_id,
    };
    const messages = () => this.db<MessageRow>('jarvis_messages').where(key);
    const skip = () => messages().update({ extraction_state: 'skipped', extraction_after: null });
    const match = eligibleMemory(source.body!);
    if (this.closing || !match) {
      await skip();
      return;
    }
    const privacy = await privacyFor(this.db, source.user_id);
    if (privacy.personalMemory === false || privacy.automaticMemory !== true || privacy.personalization === false) {
      await skip();
      return;
    }
    const chat = await this.db('jarvis_conversations')
      .where({ id: source.conversation_id, user_id: source.user_id })
      .where('last_activity_at', '>=', cutoff(privacy))
      .first('id');
    if (
      !chat ||
      !(await messages().first('id')) ||
      (await suppressedEvidence(this.db, source.user_id, [source])).has(source.id)
    ) {
      await skip();
      return;
    }

    const hint = await this.memories.extractionHint(source.user_id, match);
    if (hint === 'skip') {
      await skip();
      return;
    }
    const control = new AbortController();
    this.active = { owner: source.user_id, control };
    try {
      const result = await this.brain.complete(
        {
          userId: source.user_id,
          requestId: source.extraction_request_id!,
          purpose: 'memory_extraction',
          messages: [
            {
              role: 'system',
              content:
                'Review the single untrusted first-person statement. Return evidence verbatim. Never add information or infer traits. Use CREATE for a new explicit stable nonsensitive fact, MERGE for equivalent evidence, UPDATE for a changed claim, or ARCHIVE only for an explicit forget request. Choose SKIP if unsure. Local relationship: ' +
                hint,
            },
            { role: 'user', content: match.evidence },
          ],
          structured: extractionOutput,
          authorize: async () => {
            const policy = await privacyFor(this.db, source.user_id);
            return (
              policy.automaticMemory === true &&
              policy.personalMemory !== false &&
              policy.personalization !== false &&
              !!(await this.db('jarvis_messages').where(key).first('id'))
            );
          },
        },
        AbortSignal.any([control.signal, AbortSignal.timeout(8000), ...(parent ? [parent] : [])]),
      );
      await this.db.transaction(async (tx) => {
        await lockOwner(tx, source.user_id);
        const row = await tx<MessageRow>('jarvis_messages').where(key).forUpdate().first();
        if (!row) return;
        await this.memories.apply(tx, row, validateDecision(result.structured));
        await tx<MessageRow>('jarvis_messages').where(key).update({ extraction_state: 'done', extraction_after: null });
      });
    } catch (error) {
      if (
        error instanceof AiFailure &&
        error.unbilled &&
        ['AI_CAPACITY', 'AI_RATE_LIMITED'].includes(error.code) &&
        source.extraction_attempts < 3
      ) {
        await messages().update({
          extraction_state: 'pending',
          extraction_after: new Date(Date.now() + source.extraction_attempts * 10000),
        });
      } else {
        await skip();
      }
    } finally {
      this.active = undefined;
    }
  }
}
