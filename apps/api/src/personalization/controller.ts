import { Body, Controller, Delete, Get, HttpCode, Param, Post, Query, Req, Res, UseGuards } from '@nestjs/common';
import type { Response } from 'express';
import { z } from 'zod';
import { AccessGuard } from '../auth.js';
import { type AuthenticatedRequest, validate, withinRequest } from '../http.js';
import { PersonalService } from '../personal.js';
import { clock } from '../proactive/config.js';
import { ProactiveEngine } from '../proactive/engine.js';
import { RadarRanking } from '../radar/ranking.js';
import { otherInterests, occupationStatus, timezone, uuid } from '../schemas.js';
import { InterestRecommendations, maxExclusions } from './recommendations.js';
import { ChannelSubscriptions } from './subscriptions.js';
import { InterestValidation } from './validation.js';

const batch = z.strictObject({
  batch: z.literal(true), otherInterests: otherInterests.optional(), occupationStatus: occupationStatus.optional(),
  occupation: z.string().trim().max(120).optional(), exclude: z.array(z.string().trim().min(1).max(80)).max(maxExclusions).default([]),
});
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
  recommend(@Req() { identity }: AuthenticatedRequest, @Body() body: unknown, @Res({ passthrough: true }) response: Response) {
    const input = validate(z.union([batch, z.strictObject({}).transform(() => undefined)]), body ?? {});
    return withinRequest(response, 4500, signal => this.recommendations.get(identity.userId, signal, true, input));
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
    const { selections } = validate(z.strictObject({ selections: z.array(selection).max(this.subscriptions.followLimit) }), body);
    return this.subscriptions.reconcile(identity.userId, selections);
  }

  @Post('onboarding/complete')
  @HttpCode(200)
  async complete(@Req() { identity }: AuthenticatedRequest, @Body() body: unknown, @Res({ passthrough: true }) response: Response) {
    const owner = identity.userId;
    const input = validate(z.union([z.strictObject({
      otherInterests: otherInterests.optional(), occupationStatus, timezoneAuto: z.boolean().default(false), occupation: z.string().trim().max(120), timezone,
      briefing: z.boolean(), briefingTime: clock, push: z.boolean(),
      sourceDiscoveryConsent: z.boolean().optional(), selections: z.array(selection).min(1).max(this.subscriptions.followLimit),
    }), z.strictObject({}).transform(() => undefined)]), body ?? {});
    if (input) {
      await this.subscriptions.complete(owner, input);
      const [profile, preferences] = await Promise.all([this.personal.profile(owner), this.personal.preferences(owner)]);
      return { ...profile, preferences };
    }
    // Older clients have already persisted their draft and still expect an initial briefing.
    const complete = await this.subscriptions.complete(owner);
    if (complete) {
      await withinRequest(response, 2500, async signal => {
        const prefs = await this.personal.preferences(owner);
        if (prefs.privacy.personalization === false) return;
        if (!(await this.subscriptions.list(owner)).some(channel => channel.readiness === 'ready')) return;
        if (this.proactive.automaticEnabled && prefs.notifications.briefing) await this.proactive.enqueue(owner);
        await this.radar.runOne(signal, owner, 'local');
        if (this.proactive.automaticEnabled && prefs.notifications.briefing && !signal.aborted) await this.proactive.runOne('briefings', signal, undefined, owner);
      }).catch(() => { /* A scheduled pass can recover a queued briefing. */ });
    }
    return this.personal.profile(owner);
  }
}
