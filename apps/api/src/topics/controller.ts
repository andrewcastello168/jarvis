import { Body, Controller, Get, HttpCode, Inject, Param, Post, Query, Req, Res, UseGuards } from '@nestjs/common';
import type { Response } from 'express';
import { z } from 'zod';
import { AccessGuard } from '../auth.js';
import { CONFIG, type Config } from '../config.js';
import { validate, withinRequest, type AuthenticatedRequest } from '../http.js';
import { uuid } from '../schemas.js';
import { TopicCatalog } from './catalog.js';
import { TopicCollection } from './collection.js';
import { coverageKey } from './types.js';
import { TopicWorker } from './worker.js';

@Controller('topics')
@UseGuards(AccessGuard)
export class TopicController {
  constructor(private readonly catalog: TopicCatalog, private readonly worker: TopicWorker,
    private readonly collection: TopicCollection, @Inject(CONFIG) private readonly config: Config) {}

  @Get()
  suggestions(@Query('q') q: unknown) {
    return this.catalog.suggest(validate(z.string().trim().max(80).default(''), q));
  }

  @Post('suggestions')
  @HttpCode(200)
  suggestForProfile(@Req() { identity }: AuthenticatedRequest, @Body() body: unknown) {
    const fields = validate(z.strictObject({ occupation: z.string().max(120),
      interests: z.array(z.string().max(80)).max(30), goals: z.array(z.string().max(120)).max(30) }), body);
    return this.catalog.suggestForProfile(identity.userId, [...fields.interests, fields.occupation, ...fields.goals]);
  }

  @Get('watchlists/:id')
  watch(@Req() { identity }: AuthenticatedRequest, @Param('id') id: string) {
    return this.catalog.details(identity.userId, validate(uuid, id));
  }

  @Post('watchlists/:id/collect')
  @HttpCode(200)
  async collect(@Req() { identity }: AuthenticatedRequest, @Param('id') id: string, @Res({ passthrough: true }) response: Response) {
    const watchlist = validate(uuid, id);
    const details = await this.catalog.details(identity.userId, watchlist);
    if (!details.ready && details.sources.length) {
      await withinRequest(response, 2500, signal => this.collection.warm(identity.userId, signal, watchlist));
      return this.catalog.details(identity.userId, watchlist);
    }
    return details;
  }

  @Post('watchlists/:id/discover')
  @HttpCode(202)
  async discover(@Req() { identity }: AuthenticatedRequest, @Param('id') id: string, @Body() body: unknown,
    @Res({ passthrough: true }) response: Response) {
    const input = validate(z.strictObject({ publicLabel: z.string().trim().min(2).max(80), confirmedPublic: z.literal(true), choice: uuid.optional() }), body);
    const watchlist = validate(uuid, id);
    return withinRequest(response, Math.max(1000, this.config.topics.immediateMs), async signal => {
      const job = await this.catalog.nominate(identity.userId, watchlist, input.publicLabel, input.choice);
      if (this.config.topics.immediateMs && !signal.aborted) {
        const result = job.key ? await this.worker.runOne(signal, job.key) : null;
        const topicId = job.topicId ?? (result && 'topicId' in result ? result.topicId : undefined);
        if (topicId && !signal.aborted) {
          if (result?.state === 'resolved') await this.worker.runOne(signal, coverageKey(topicId));
          await this.collection.warm(identity.userId, signal, watchlist);
        }
      }
      return this.catalog.details(identity.userId, watchlist);
    });
  }
}
