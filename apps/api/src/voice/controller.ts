import { Controller, Get, HttpCode, Inject, Param, Post, Req, Res, UseGuards } from '@nestjs/common';
import type { Response } from 'express';
import { z } from 'zod';
import { AccessGuard, AuthRateLimit } from '../auth';
import { CONFIG, type Config } from '../config';
import { type AuthenticatedRequest, validate } from '../http';
import { VoiceService } from './service';

@Controller('voice')
@UseGuards(AccessGuard)
export class VoiceController {
  constructor(private readonly voice: VoiceService, private readonly limit: AuthRateLimit, @Inject(CONFIG) private readonly config: Config) {}

  @Get('status')
  status(@Req() request: AuthenticatedRequest) { return this.voice.status(request.identity.userId); }

  @Post('transcriptions/:requestId')
  @HttpCode(200)
  async transcribe(@Req() request: AuthenticatedRequest, @Res({ passthrough: true }) response: Response, @Param('requestId') key: string) {
    const id = validate(z.uuid(), key);
    // Charge malformed recordings against a process-local upload limit too.
    this.limit.check(response, 'voice-upload:' + request.identity.userId, 2 * this.config.voice.userRate + 8);
    this.limit.check(response, 'voice-upload-global', 2 * this.config.voice.appRate + 20);
    const cancel = new AbortController();
    const closed = () => { if (!response.writableEnded) cancel.abort(); };
    response.once('close', closed);
    try {
      if (response.destroyed) cancel.abort();
      return await this.voice.transcribe(request.identity.userId, id, request, cancel.signal);
    } finally { response.off('close', closed); }
  }
}
