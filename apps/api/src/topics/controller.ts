import { Body, Controller, Get, HttpCode, Param, Post, Query, Req, UseGuards } from '@nestjs/common';
import { z } from 'zod';
import { AccessGuard } from '../auth';
import { validate, type AuthenticatedRequest } from '../http';
import { uuid } from '../schemas';
import { TopicCatalog } from './catalog';

@Controller('topics')
@UseGuards(AccessGuard)
export class TopicController {
  constructor(private readonly catalog: TopicCatalog) {}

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
  discover(@Req() { identity }: AuthenticatedRequest, @Param('id') id: string, @Body() body: unknown) {
    const input = validate(z.strictObject({ publicLabel: z.string().trim().min(2).max(80), confirmedPublic: z.literal(true), choice: uuid.optional() }), body);
    return this.catalog.nominate(identity.userId, validate(uuid, id), input.publicLabel, input.choice);
  }
}
