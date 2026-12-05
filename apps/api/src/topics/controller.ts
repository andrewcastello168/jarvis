import { Body, Controller, Get, HttpCode, Inject, Param, Post, Query, Req, Res, UseGuards } from '@nestjs/common';
import type { Response } from 'express';
import type { Knex } from 'knex';
import { z } from 'zod';
import { AccessGuard } from '../auth';
import { CONFIG, DB, type Config } from '../config';
import { DiscoveryPoller } from '../discovery/poller';
import { RadarRanking } from '../radar/ranking';
import { validate, withinRequest, type AuthenticatedRequest } from '../http';
import { uuid } from '../schemas';
import { freshMappings, TopicCatalog } from './catalog';
import { coverageKey } from './types';
import { TopicWorker } from './worker';

@Controller('topics')
@UseGuards(AccessGuard)
export class TopicController {
  constructor(private readonly catalog: TopicCatalog, private readonly worker: TopicWorker,
    private readonly poller: DiscoveryPoller, private readonly radar: RadarRanking, @Inject(DB) private readonly db: Knex,
    @Inject(CONFIG) private readonly config: Config) {}

  @Get()
  suggestions(@Query('q') q: unknown) {
    return this.catalog.suggest(validate(z.string().trim().max(80).default(''), q));
  }

  @Get('watchlists/:id')
  watch(@Req() { identity }: AuthenticatedRequest, @Param('id') id: string) {
    return this.catalog.details(identity.userId, validate(uuid, id));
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
          if (!signal.aborted) {
            const source = await freshMappings(this.db, topicId).whereNull('s.last_successful_poll_at')
              .where('s.next_poll_at', '<=', new Date()).orderBy('s.next_poll_at').first('s.id');
            if (source) await this.poller.runCycle(signal, source.id, { retainLogs: false, dueOnly: true });
            if (!signal.aborted) await this.radar.runOne(signal, identity.userId, 'local');
          }
        }
      }
      return this.catalog.details(identity.userId, watchlist);
    });
  }
}
