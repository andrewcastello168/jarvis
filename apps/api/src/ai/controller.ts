import { Body, Controller, Get, Post, Req, Res, UseGuards } from '@nestjs/common';
import { once } from 'node:events';
import type { Response } from 'express';
import { z } from 'zod';
import { AccessGuard } from '../auth.js';
import { ApiError, type AuthenticatedRequest, validate } from '../http.js';
import { AiFailure } from './contracts.js';
import { ConversationService } from '../assistant/conversations.js';
import { MemoryWorker } from '../assistant/memory-worker.js';
import { RadarRanking } from '../radar/ranking.js';
import { ProactiveEngine } from '../proactive/engine.js';
import { localPluginTurn, PluginRouting } from '../plugins/routing.js';
import { TopicWorker } from '../topics/worker.js';
import { BrainService } from './service.js';

const identifiers = { requestId: z.uuid(), conversationId: z.uuid() };
const chatBody = z.union([
  z.strictObject({ ...identifiers, message: z.string().trim().min(1).max(4000) }),
  z.strictObject({ ...identifiers, retryOf: z.uuid() }),
]);

function normalized(error: unknown) {
  return error instanceof AiFailure ? error : new AiFailure('PROVIDER_UNAVAILABLE');
}

@Controller('ai')
@UseGuards(AccessGuard)
export class BrainController {
  constructor(private readonly brain: BrainService, private readonly conversations: ConversationService, private readonly memory: MemoryWorker, private readonly radar: RadarRanking, private readonly topics: TopicWorker, private readonly proactive: ProactiveEngine, private readonly plugins: PluginRouting) {}

  @Get('config')
  async config(@Req() req: AuthenticatedRequest) { return { ...await this.brain.accountMetadata(req.identity.userId), localPlugins: this.plugins.localAvailable }; }

  @Get('usage')
  usage(@Req() request: AuthenticatedRequest) { return this.brain.usage(request.identity.userId); }

  @Post('chat')
  async chat(@Req() request: AuthenticatedRequest, @Res() response: Response, @Body() body: unknown) {
    const input = validate(chatBody, body);
    const controller = new AbortController();
    const disconnected = () => { if (!response.writableEnded) controller.abort(); };
    response.once('close', disconnected);
    if (response.destroyed) controller.abort();

    let attempt: Awaited<ReturnType<ConversationService['start']>> | undefined;
    try {
      const userId = request.identity.userId;
      attempt = await this.conversations.start(userId, input, 'message' in input && localPluginTurn(input.message));
      if (attempt.prompt.local_only) {
        const result = await this.plugins.execute(userId, attempt.prompt, attempt.reply, controller.signal);
        if (!await this.conversations.finishLocal(attempt, result.text)) throw new AiFailure('AI_CANCELLED');
        if (!response.destroyed) {
          response.status(200);
          response.setHeader('Content-Type', 'application/x-ndjson; charset=utf-8');
          response.setHeader('X-Accel-Buffering', 'no');
          response.write(JSON.stringify({ type: 'delta', text: result.text }) + '\n');
          if (result.activity) response.write(JSON.stringify({ type: 'tool', activity: result.activity }) + '\n');
          response.end(JSON.stringify({ type: 'done', requestId: input.requestId, usage: null }) + '\n');
        }
        return;
      }
      await Promise.all([this.memory.yieldToChat(userId), this.radar.yieldToChat(userId), this.topics.yieldToChat(userId), this.proactive.yieldToChat(userId)]);
      const { run, sources } = await this.conversations.prepare(userId, attempt, controller.signal);
      if (!controller.signal.aborted) {
        response.status(200);
        response.setHeader('Content-Type', 'application/x-ndjson; charset=utf-8');
        response.setHeader('X-Accel-Buffering', 'no');
        response.flushHeaders();
        response.write(JSON.stringify({ type: 'context', sources }) + '\n');
      }
      const result = await run.execute(async (text, signal) => {
        signal.throwIfAborted();
        if (!response.write(JSON.stringify({ type: 'delta', text }) + '\n')) {
          await once(response, 'drain', { signal });
        }
      });
      const saved = await this.conversations.finish(attempt, { text: result.text, model: run.model });
      if (!saved) throw new AiFailure('AI_CANCELLED');
      if (!response.destroyed) response.end(JSON.stringify({ type: 'done', requestId: input.requestId, usage: result.usage }) + '\n');
    } catch (error) {
      const failure = normalized(error);
      if (attempt) await this.conversations.finish(attempt, failure).catch(() => { /* The persisted lease covers interrupted writes. */ });
      if (response.destroyed) return;
      if (response.headersSent) {
        response.end(JSON.stringify({ type: 'error', error: { code: failure.code, message: failure.message, retryable: failure.retryable } }) + '\n');
        return;
      }
      if (error instanceof ApiError) throw error;
      throw new ApiError(failure.status, failure.code, failure.message);
    } finally {
      response.off('close', disconnected);
    }
  }
}
