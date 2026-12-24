import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, Query, Req, Res, UseGuards } from '@nestjs/common';
import type { Response } from 'express';
import { z } from 'zod';
import { AccessGuard } from '../auth.js';
import { validate, type AuthenticatedRequest } from '../http.js';
import { action, scopes, writeScopes } from './contracts.js';
import { PluginService } from './service.js';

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
  constructor(private readonly plugins: PluginService) {}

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
    const input = validate(z.strictObject({ mode: z.enum(['live','mock']), scopes: z.array(z.enum(writeScopes)).max(3).optional() }), body);
    if (this.plugins.live !== (input.mode === 'live')) validate(z.never(), body);
    return this.plugins.connect(identity.userId, slug, new Date(), input.scopes);
  }

  @Delete('plugins/:slug/connection')
  @HttpCode(204)
  disconnect(@Req() { identity }: AuthenticatedRequest, @Param('slug') slug: string) {
    return this.plugins.disconnect(identity.userId, slug);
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


// A callback has no mobile bearer token. The one-use server-side state
// binds the grant to the authenticated account that initiated linking.
@Controller('plugins/lapse')
export class LapseCallback {
  constructor(private readonly plugins: PluginService) {}

  @Get('callback')
  async callback(@Query() query: unknown, @Res() response: Response) {
    const input = z.object({ state:z.string().regex(/^[a-zA-Z0-9_-]{43}$/),
      iss:z.string().max(2048).optional(),code:z.string().min(1).max(2048).optional(),error:z.string().optional() }).safeParse(query);
    let linked = false;
    if (input.success) {
      try { linked = await this.plugins.callback(input.data.state, input.data.error ? undefined : input.data.code, input.data.iss); }
      catch { /* No provider error, identity, state or credential reaches the response. */ }
    }
    response.setHeader('Cache-Control','no-store');
    response.setHeader('Referrer-Policy','no-referrer');
    response.setHeader('Content-Security-Policy', "default-src 'none'; frame-ancestors 'none'");
    // A static deep link only opens the screen. The app checks its own grant
    // through the authenticated API before it can show a connection.
    const message = linked ? 'Lapse connected. Return to JARVIS to manage briefing access.' :
      'Lapse was not connected. Return to JARVIS to try again.';
    response.status(linked ? 200 : 400).type('html').send(
      '<!doctype html><html lang="en"><meta name="viewport" content="width=device-width,initial-scale=1"><title>JARVIS</title>'+
      '<main><h1>JARVIS</h1><p>'+message+'</p><a href="jarvis://integration/lapse">Return to JARVIS</a></main></html>');
  }
}
