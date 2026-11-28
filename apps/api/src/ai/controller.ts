import { Body, Controller, Get, Post, Req, Res, UseGuards } from '@nestjs/common';
import { once } from 'node:events';
import type { Response } from 'express';
import { z } from 'zod';
import { AccessGuard } from '../auth';
import { ApiError, type AuthenticatedRequest, validate } from '../http';
import { AiFailure } from './contracts';
import { BrainService } from './service';

const chatBody = z.strictObject({
  requestId: z.uuid(),
  messages: z.array(z.strictObject({
    role: z.enum(['user', 'assistant']), content: z.string().trim().min(1).max(4000),
  })).min(1).max(13),
}).refine(input => input.messages.length % 2 === 1 &&
  input.messages.every((message, index) => message.role === (index % 2 === 0 ? 'user' : 'assistant')),
{ path: ['messages'], message: 'Send alternating user and assistant messages ending with your message.' });

function normalized(error: unknown) {
  return error instanceof AiFailure ? error : new AiFailure('PROVIDER_UNAVAILABLE');
}

@Controller('ai')
@UseGuards(AccessGuard)
export class BrainController {
  constructor(private readonly brain: BrainService) {}

  @Get('config')
  config() { return this.brain.metadata(); }

  @Get('usage')
  usage(@Req() request: AuthenticatedRequest) { return this.brain.usage(request.identity.userId); }

  @Post('chat')
  async chat(@Req() request: AuthenticatedRequest, @Res() response: Response, @Body() body: unknown) {
    const input = validate(chatBody, body);
    const controller = new AbortController();
    const disconnected = () => { if (!response.writableEnded) controller.abort(); };
    response.once('close', disconnected);
    if (response.destroyed) controller.abort();

    try {
      const run = await this.brain.chat(request.identity.userId, input.requestId, input.messages, controller.signal);
      try {
        if (!controller.signal.aborted) {
          response.status(200);
          response.setHeader('Content-Type', 'application/x-ndjson; charset=utf-8');
          response.setHeader('X-Accel-Buffering', 'no');
          response.flushHeaders();
        }
        const result = await run.execute(async (text, signal) => {
          signal.throwIfAborted();
          if (!response.write(JSON.stringify({ type: 'delta', text }) + '\n')) {
            await once(response, 'drain', { signal });
          }
        });
        if (!response.destroyed) response.end(JSON.stringify({ type: 'done', requestId: input.requestId, usage: result.usage }) + '\n');
      } catch (error) {
        if (!response.destroyed) {
          const failure = normalized(error);
          response.end(JSON.stringify({ type: 'error', error: { code: failure.code, message: failure.message, retryable: failure.retryable } }) + '\n');
        }
      }
    } catch (error) {
      if (response.destroyed) return;
      const failure = normalized(error);
      throw new ApiError(failure.status, failure.code, failure.message);
    } finally {
      response.off('close', disconnected);
    }
  }
}
