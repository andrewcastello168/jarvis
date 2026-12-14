import { Body, Controller, Delete, Get, HttpCode, Param, Post, Query, Req, Res, UseGuards } from '@nestjs/common';
import type { Response } from 'express';
import { z } from 'zod';
import { AccessGuard } from '../auth';
import { type AuthenticatedRequest, validate, withinRequest } from '../http';
import { PersonalService } from '../personal';
import { ProactiveEngine } from '../proactive/engine';
import { RadarRanking } from '../radar/ranking';
import { uuid } from '../schemas';
import { InterestRecommendations } from './recommendations';
import { ChannelSubscriptions } from './subscriptions';
import { InterestValidation } from './validation';

const selection = z.union([z.strictObject({ topicId: uuid }), z.strictObject({ candidate: z.string().max(512) })]);

@Controller('channels')
@UseGuards(AccessGuard)
export class ChannelsController {
  constructor(private readonly subscriptions: ChannelSubscriptions, private readonly recommendations: InterestRecommendations,
    private readonly validator: InterestValidation, private readonly personal: PersonalService, private readonly radar: RadarRanking,
    private readonly proactive: ProactiveEngine) {}

  @Get('search')
  search(@Query('q') query: unknown) {
    return this.validator.search(validate(z.string().trim().max(80), query));
  }

  @Get('recommendations')
  existing(@Req() { identity }: AuthenticatedRequest) {
    return this.recommendations.get(identity.userId, AbortSignal.timeout(1000), false);
  }

  @Post('recommendations')
  @HttpCode(200)
  recommend(@Req() { identity }: AuthenticatedRequest, @Res({ passthrough: true }) response: Response) {
    return withinRequest(response, 4500, signal => this.recommendations.get(identity.userId, signal, true));
  }

  @Post('validate')
  @HttpCode(200)
  validateInterest(@Req() { identity }: AuthenticatedRequest, @Body() body: unknown, @Res({ passthrough: true }) response: Response) {
    const { name } = validate(z.strictObject({ name: z.string().max(80) }), body);
    return withinRequest(response, 4000, signal => this.validator.validate(identity.userId, name, signal));
  }

  @Get()
  list(@Req() { identity }: AuthenticatedRequest) {
    return this.subscriptions.list(identity.userId);
  }

  @Get(':id')
  detail(@Req() { identity }: AuthenticatedRequest, @Param('id') id: string) {
    return this.subscriptions.detail(identity.userId, validate(uuid, id));
  }

  @Get(':id/articles')
  articles(@Req() { identity }: AuthenticatedRequest, @Param('id') id: string, @Query() query: unknown) {
    const { limit, offset } = validate(z.strictObject({
      limit: z.coerce.number().int().min(1).max(24).default(12),
      offset: z.coerce.number().int().min(0).max(588).default(0),
    }), query);
    return this.subscriptions.articles(identity.userId, validate(uuid, id), limit, offset);
  }

  @Post()
  @HttpCode(200)
  async follow(@Req() { identity }: AuthenticatedRequest, @Body() body: unknown, @Res({ passthrough: true }) response: Response) {
    const channel = await this.subscriptions.follow(identity.userId, validate(selection, body));
    if (channel.readiness === 'ready') await this.refreshRadar(identity.userId, response);
    return channel;
  }

  @Delete(':id')
  @HttpCode(204)
  async unfollow(@Req() { identity }: AuthenticatedRequest, @Param('id') id: string, @Res({ passthrough: true }) response: Response) {
    await this.subscriptions.unfollow(identity.userId, validate(uuid, id));
    await this.refreshRadar(identity.userId, response);
  }

  private async refreshRadar(owner: string, response: Response) {
    await withinRequest(response, 1500, signal => this.radar.runOne(signal, owner, 'local')).catch(() => {});
  }

  @Post('onboarding/selections')
  @HttpCode(200)
  reconcile(@Req() { identity }: AuthenticatedRequest, @Body() body: unknown) {
    const { selections } = validate(z.strictObject({ selections: z.array(selection).max(30) }), body);
    return this.subscriptions.reconcile(identity.userId, selections);
  }

  @Post('onboarding/complete')
  @HttpCode(200)
  async complete(@Req() { identity }: AuthenticatedRequest, @Res({ passthrough: true }) response: Response) {
    const owner = identity.userId;
    const complete = await this.subscriptions.complete(owner);
    if (complete) {
      await withinRequest(response, 2500, async signal => {
        const prefs = await this.personal.preferences(owner);
        if (prefs.privacy.personalization === false) return;
        if (!(await this.subscriptions.list(owner)).some(channel => channel.readiness === 'ready')) return;
        if (prefs.notifications.briefing) await this.proactive.enqueue(owner);
        await this.radar.runOne(signal, owner, 'local');
        if (prefs.notifications.briefing && !signal.aborted) await this.proactive.runOne('briefings', signal, undefined, owner);
      }).catch(() => { /* A scheduled pass can recover a queued briefing. */ });
    }
    return this.personal.profile(owner);
  }
}
