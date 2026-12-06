import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, Query, Req, Res, UseGuards } from '@nestjs/common';
import type { Response } from 'express';
import { z } from 'zod';
import { AccessGuard } from '../auth';
import { validate, type AuthenticatedRequest } from '../http';
import { action, scopes } from './contracts';
import { PluginService } from './service';
import { LapseLink } from './lapse-link';

async function cancellable<T>(response: Response, run: (signal: AbortSignal) => Promise<T>) {
  const controller = new AbortController();
  const abort = () => controller.abort();
  response.once('close', abort);
  if (response.destroyed) abort();
  try { return await run(controller.signal); }
  finally { response.off('close', abort); }
}

@Controller()
@UseGuards(AccessGuard)
export class PluginController {
  constructor(private readonly plugins: PluginService, private readonly lapse: LapseLink) {}

  @Get('plugins')
  catalog(@Req() { identity }: AuthenticatedRequest) {
    return this.plugins.catalog(identity.userId);
  }

  @Get('plugins/:slug')
  detail(@Req() { identity }: AuthenticatedRequest, @Param('slug') slug: string) {
    return this.plugins.detail(identity.userId, slug);
  }

  @Post('plugins/:slug/connect')
  @HttpCode(200)
  connect(@Req() { identity }: AuthenticatedRequest, @Param('slug') slug: string, @Body() body: unknown) {
    validate(z.strictObject({ mode: z.literal('mock') }), body);
    return this.plugins.connect(identity.userId, slug);
  }

  @Post('plugins/lapse/link')
  @HttpCode(200)
  start(@Req() { identity }: AuthenticatedRequest, @Body() body: unknown) {
    const { surface } = validate(z.strictObject({ surface: z.enum(['web', 'native']) }), body);
    return this.lapse.start(identity, surface);
  }

  @Post('plugins/lapse/link/finish')
  @HttpCode(200)
  finish(@Req() { identity }: AuthenticatedRequest, @Body() body: unknown) {
    const { link } = validate(z.strictObject({ link: z.string().regex(/^[A-Za-z0-9_-]{43}$/) }), body);
    return this.plugins.finishLink(identity, link);
  }

  @Delete('plugins/:slug/connection')
  async disconnect(@Req() { identity }: AuthenticatedRequest, @Param('slug') slug: string, @Res({ passthrough: true }) response: Response) {
    const result = await this.plugins.disconnect(identity.userId, slug);
    if (!result) response.status(204);
    return result;
  }

  @Patch('plugins/:slug/permissions/:scope')
  permission(@Req() { identity }: AuthenticatedRequest, @Param('slug') slug: string, @Param('scope') scope: string, @Body() body: unknown) {
    const { granted } = validate(z.strictObject({ granted: z.boolean() }), body);
    return this.plugins.changeScope(identity.userId, slug, validate(z.enum(scopes), scope), granted);
  }

  @Get('plugins/:slug/audit')
  audit(@Req() { identity }: AuthenticatedRequest, @Param('slug') slug: string, @Query('offset') offset: unknown) {
    return this.plugins.history(identity.userId, slug, validate(z.coerce.number().int().min(0).max(1000).default(0), offset));
  }

  @Post('plugins/:slug/actions')
  @HttpCode(202)
  async stage(@Req() { identity }: AuthenticatedRequest, @Param('slug') slug: string, @Body() body: unknown, @Res({ passthrough: true }) response: Response) {
    await this.plugins.detail(identity.userId, slug);
    const { requestId, tool, args } = validate(z.strictObject({ requestId: z.uuid(), tool: z.string().min(1).max(48), args: z.unknown() }), body);
    return cancellable(response, signal => this.plugins.run(identity.userId, requestId, action(tool, args), { origin: 'manual' }, signal));
  }

  @Get('plugin-actions/:id')
  status(@Req() { identity }: AuthenticatedRequest, @Param('id') id: string) {
    return this.plugins.status(identity.userId, validate(z.uuid(), id));
  }

  @Post('plugin-actions/:id/decision')
  @HttpCode(200)
  decide(@Req() { identity }: AuthenticatedRequest, @Param('id') id: string, @Body() body: unknown, @Res({ passthrough: true }) response: Response) {
    const { decision } = validate(z.strictObject({ decision: z.enum(['confirm', 'cancel']) }), body);
    return cancellable(response, signal => this.plugins.decide(identity.userId, validate(z.uuid(), id), decision, signal));
  }
}
