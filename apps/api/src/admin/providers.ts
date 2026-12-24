import { conditions, ordered, routeSettings } from '../ai/routing.js';
import { activity, routingReady } from './telemetry.js';
import { ApiError, withinRequest } from '../http.js';
import type { Response } from 'express';
import { Injectable, Query, Res, type CanActivate, type ExecutionContext } from '@nestjs/common';
import { isDeepStrictEqual } from 'node:util';
import { randomUUID } from 'node:crypto';
import { providerOptions, bases } from '../ai/providers.js';
import { AiFailure } from '../ai/contracts.js';
import { Body, Controller, Delete, Get, HttpCode, Inject, Param, Post, Put, Req, UseGuards } from '@nestjs/common';
import type { Knex } from 'knex';
import { z } from 'zod';
import { BrainService } from '../ai/service.js';
import { modelSchema, purposes } from '../ai/config.js';
import { inferhubBidDefaults } from '../ai/bids.js';
import { AccessGuard } from '../auth.js';
import { CONFIG, DB, type Config } from '../config.js';
import { type AuthenticatedRequest, validate } from '../http.js';
import { AdminGuard, change } from './access.js';
import { credential, managedProvider, readModel, vendorId, vendors, type Route } from './runtime.js';
import { audit, conflict, denied, seal } from './security.js';

const providerInput = z.strictObject({
  name: z.string().trim().min(1).max(80),
  enabled: z.boolean(),
  key: credential.optional(),
  version: z.number().int().optional(),
  options: providerOptions.optional(),
  models: z
    .array(
      z.preprocess(
        (raw) => {
          if (
            raw &&
            typeof raw === 'object' &&
            'adaptiveBidding' in raw &&
            raw.adaptiveBidding === true &&
            !('inputMicrosPerMillion' in raw) &&
            !('outputMicrosPerMillion' in raw)
          )
            return { ...raw, ...inferhubBidDefaults };
          return raw;
        },
        modelSchema.refine(
          (model) =>
            !model.id.startsWith('mock/') &&
            (model.providerPricing === true || (model.inputMicrosPerMillion > 0 && model.outputMicrosPerMillion > 0)),
        ),
      ),
    )
    .max(50),
});
const target = z.strictObject({ provider: vendorId, model: z.string().min(1).max(160) });
const routeInput = target
  .extend({
    fallback: target.optional(),
    fallbacks: z
      .array(target.extend({ enabled: z.boolean().optional() }))
      .max(9)
      .optional(),
    ...routeSettings,
  })
  .refine((r) => !(r.fallback && r.fallbacks));
const reference = z.union([routeInput, z.literal('off'), z.literal('inherit')]);
const compatible = (purpose: string, model: { streaming: boolean; structuredOutput: boolean }) =>
  purpose === 'assistant_chat' || model.structuredOutput;

@Injectable()
class RoutingWriteGuard implements CanActivate {
  constructor(@Inject(DB) private readonly db: Knex) {}

  async canActivate(context: ExecutionContext) {
    const { method } = context.switchToHttp().getRequest<AuthenticatedRequest>();
    if (method === 'GET' || method === 'HEAD' || (await routingReady(this.db))) return true;
    throw new ApiError(
      503,
      'AI_MIGRATION_REQUIRED',
      'Apply database migration 18 before making AI changes or running tests.',
    );
  }
}

@Controller('admin/ai')
@UseGuards(AccessGuard, AdminGuard, RoutingWriteGuard)
export class ProviderController {
  constructor(
    @Inject(DB) private readonly db: Knex,
    @Inject(CONFIG) private readonly config: Config,
    private readonly brain: BrainService,
  ) {}

  @Get()
  async catalog() {
    const migrationRequired = !(await routingReady(this.db));
    const { routes, version } = await this.db('jarvis_system').first('routes', 'version');
    const providers = await this.db('jarvis_providers')
      .whereNot('key', 'mock')
      .whereNull('retired_at')
      .orderBy('name');
    const models = await this.db('jarvis_models').orderBy('model_id');
    const probes = await this.db('jarvis_token_usage')
      .where({ purpose: 'provider_probe', simulated: false })
      .distinctOn('provider_key', 'model_id')
      .select('provider_key', 'model_id', 'created_at', 'status', 'error_code')
      .orderBy('provider_key')
      .orderBy('model_id')
      .orderBy('created_at', 'desc');
    return {
      version,
      migrationRequired,
      conditions,
      probes,
      vendors: vendors.options,
      bases,
      inferhubBidDefaults,
      supportsProviderPricing: true,
      purposes,
      effective: Object.fromEntries(
        purposes.map((purpose) => {
          const selected = routes[purpose] ?? routes.default;
          return [
            purpose,
            {
              source: routes[purpose] ? 'Feature' : routes.default ? 'Global' : 'Deployment',
              model: this.brain.route(purpose)?.id ?? null,
              provider: selected?.provider ?? this.config.ai.mode,
              available: this.brain.canRun(purpose),
              disabled: selected === 'off',
            },
          ];
        }),
      ),
      routes: Object.fromEntries(
        Object.entries(routes as Record<string, Route>).map(([id, r]) => [
          id,
          r === 'off' ? r : { ...r, fallback: undefined, fallbacks: ordered(r) },
        ]),
      ),
      encryption: !!this.config.credentialKey,
      environment: this.config.ai.mode === 'inferhub' ? this.config.ai.routes : {},
      providers: providers.map((row) => ({
        key: row.key,
        catalog: (row.catalog ?? []).map((item: { id: string }) => item.id),
        hints: Object.fromEntries(
          (row.catalog ?? [])
            .filter((item: { hints?: object }) => item.hints)
            .map((item: { id: string; hints: object }) => [item.id, item.hints]),
        ),
        prices: Object.fromEntries(
          (row.catalog ?? [])
            .filter((item: { price?: object }) => item.price)
            .map((item: { id: string; price: object }) => [item.id, item.price]),
        ),
        syncedAt: row.synced_at ?? null,
        name: row.name,
        options: row.options,
        inferenceAt: row.inference_at,
        enabled: row.enabled,
        testedAt: row.tested_at,
        testOk: row.test_ok,
        configured: !!row.credential || (row.key === 'inferhub' && !!this.config.ai.key),
        models: models.filter((model) => model.provider_key === row.key).map(readModel),
      })),
    };
  }

  @Put('providers/:vendor')
  configure(@Req() req: AuthenticatedRequest, @Param('vendor') raw: string, @Body() body: unknown) {
    const vendor = validate(vendorId, raw);
    const input = validate(providerInput, body);
    if (vendor !== 'inferhub' && input.models.some((model) => model.adaptiveBidding || model.providerPricing))
      throw conflict('Standard pricing and automatic bids are available only for InferHub.');
    if (new Set(input.models.map((row) => row.id)).size !== input.models.length)
      throw conflict('Duplicate model ID. Edit the existing model in Model Library.');
    // InferHub publishes both single-segment IDs and upstream/model IDs.
    if (vendor !== 'inferhub' && !vendor.startsWith('custom-') && input.models.some((row) => row.id.includes('/')))
      throw conflict('Choose a model ID without a slash for this provider.');
    if (vendor === 'anthropic' && input.models.some((row) => row.structuredOutput))
      throw conflict('Use the Anthropic compatibility endpoint for streaming chat only.');
    return change(
      this.db,
      req,
      'provider.updated',
      vendor,
      async (tx, owner) => {
        if (!owner) throw denied();
        await tx.raw('select pg_advisory_xact_lock(4849158, 2)');
        const current = await tx('jarvis_providers').where({ key: vendor }).first();
        const options = input.options ?? current?.options ?? {};
        if (!!options.baseUrl !== vendor.startsWith('custom-'))
          throw conflict('Custom providers require their own HTTPS base URL.');
        if (options.baseUrl !== current?.options?.baseUrl && !input.key)
          throw conflict('Supply a new key when changing endpoint.');
        if (options.defaultModel && !input.models.some((m) => m.enabled && m.id === options.defaultModel))
          throw conflict('Select a configured default model.');
        const encrypted = input.key
          ? seal(this.config.credentialKey, 'provider/' + vendor, input.key)
          : current?.credential;
        if (input.enabled && !encrypted && !(vendor === 'inferhub' && this.config.ai.key))
          throw conflict('Add a credential before enabling this provider.');
        const { routes, version } = await tx('jarvis_system').first('routes', 'version');
        if (input.version !== undefined && version !== input.version)
          throw conflict('Settings changed. Reload before saving.');
        for (const [purpose, route] of Object.entries(routes as Record<string, Route>)) {
          if (route === 'off') continue;
          for (const target of [route, ...ordered(route)]) {
            if (target?.provider !== vendor) continue;
            const m = input.models.find((row) => row.id === target.model);
            if (
              !input.enabled ||
              !m?.enabled ||
              !compatible(purpose, m) ||
              (route.maxOutputTokens ?? 0) > m.maxOutputTokens
            )
              throw conflict('Update dependent routes first.');
          }
        }
        const invalidate = !!input.key || current?.retired_at || !isDeepStrictEqual(current?.options, options);
        await tx('jarvis_providers')
          .insert({
            key: vendor,
            name: input.name,
            enabled: input.enabled,
            managed: true,
            options,
            retired_at: null,
            ...(invalidate && {
              inference_at: null,
              tested_at: null,
              test_ok: null,
              catalog: '[]',
              synced_at: null,
            }),
            credential: encrypted ?? null,
            secret_ref: encrypted ? 'encrypted' : (current?.secret_ref ?? null),
            updated_at: new Date(),
          })
          .onConflict('key')
          .merge();
        await tx('jarvis_models').where({ provider_key: vendor }).update({ enabled: false });
        if (input.models.length)
          await tx('jarvis_models')
            .insert(
              input.models.map((model) => ({
                provider_key: vendor,
                model_id: model.id,
                name: model.name,
                enabled: model.enabled,
                capabilities: {
                  providerPricing: model.providerPricing,
                  adaptiveBidding: model.adaptiveBidding,
                  streaming: model.streaming,
                  structuredOutput: model.structuredOutput,
                  streamUsageOption: model.streamUsageOption,
                  outputParameter: model.outputParameter,
                },
                max_input_tokens: model.maxInputTokens,
                max_output_tokens: model.maxOutputTokens,
                timeout_ms: model.timeoutMs,
                input_price_micros_per_million: model.inputMicrosPerMillion,
                output_price_micros_per_million: model.outputMicrosPerMillion,
                cached_price_micros_per_million: model.cachedMicrosPerMillion ?? null,
                updated_at: new Date(),
              })),
            )
            .onConflict(['provider_key', 'model_id'])
            .merge();
        await tx('jarvis_system').increment('version');
      },
      {
        models: input.models.map((row) => row.id),
        ...(vendor === 'inferhub' && { standard_pricing: input.models.filter((m) => m.providerPricing).map((m) => m.id) }),
        enabled: input.enabled,
        rotated: !!input.key,
      },
    );
  }

  @Post('providers/:vendor/test')
  @HttpCode(200)
  async test(@Req() req: AuthenticatedRequest, @Param('vendor') raw: string) {
    const vendor = validate(vendorId, raw);
    const result = await change(this.db, req, 'provider.checked', vendor, async (tx, owner) => {
      if (!owner) throw denied();
      const row = await tx('jarvis_providers').where({ key: vendor, enabled: true }).forUpdate().first();
      if (!row) throw conflict('Save and enable the provider first.');
      const provider = managedProvider(this.config, vendor, row.credential, undefined, row.options);
      if (!provider.available) throw conflict('Missing credential.');
      let error = '';
      const catalog = await provider.discover(AbortSignal.timeout(10000)).catch((e) => {
        error = e instanceof AiFailure ? e.message : 'Provider unavailable.';
        return null;
      });
      const models = await tx('jarvis_models')
        .where({ provider_key: vendor, enabled: true })
        .pluck<string[]>('model_id');
      const missing = models.filter((id) => !catalog?.some((item) => item.id === id));
      const ids = [
        ...new Set(catalog?.map((m) => m.id).filter((id) => /^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,159}$/.test(id)) ?? []),
      ];
      // Only allow explicit USD-per-million fields. Never infer units from ambiguous strings.
      const entries = new Map(catalog?.map((item) => [item.id, item]));
      const snapshot = ids.map((id) => {
        const { pricing: q, hints } = entries.get(id)!;
        return {
          id,
          hints,
          price: q ? { input: q.input_usd_per_million, output: q.output_usd_per_million } : undefined,
        };
      });
      const ok = !!catalog;
      await tx('jarvis_providers')
        .where({ key: vendor })
        .update({
          tested_at: new Date(),
          test_ok: ok,
          ...(ok && { catalog: JSON.stringify(snapshot), synced_at: new Date() }),
        });
      return {
        error,
        ids,
        available: catalog?.length ?? 0,
        missing,
        failed: !catalog,
      };
    });
    if (!('available' in result) || result.failed)
      throw conflict('error' in result ? result.error : 'Catalog unavailable.');
    return result;
  }

  @Get('requests')
  requests(@Query() query: unknown) {
    return activity(this.db, query);
  }

  @Get('costs')
  costs(@Query() query: unknown) {
    return activity(this.db, query, true);
  }

  @Get('logs')
  logs() {
    return this.db('jarvis_token_usage')
      .where({ simulated: false })
      .select(
        'created_at',
        'provider_key',
        'model_id',
        'purpose',
        'status',
        'input_tokens',
        'output_tokens',
        'error_code',
        'cost_kind',
        this.db.raw("case when cost_kind in ('estimated','confirmed') then charged_micros end as cost"),
        this.db.raw('round(extract(epoch from (finished_at-created_at))*1000) as latency'),
      )
      .orderBy('created_at', 'desc')
      .limit(100);
  }

  @Delete('providers/:vendor')
  retire(@Req() req: AuthenticatedRequest, @Param('vendor') raw: string) {
    const key = validate(vendorId, raw);
    return change(this.db, req, 'provider.retired', key, async (tx, owner) => {
      if (!owner) throw denied();
      const { routes } = await tx('jarvis_system').first('routes');
      if (
        Object.values(routes as Record<string, Route>).some(
          (r) => r !== 'off' && [r, ...ordered(r)].some((t) => t.provider === key),
        )
      )
        throw conflict('Update dependent routes first.');
      if (
        !(await tx('jarvis_providers').where({ key }).whereNull('retired_at').update({
          enabled: false,
          credential: null,
          secret_ref: null,
          managed: true,
          options: {},
          retired_at: new Date(),
        }))
      )
        throw conflict('Provider unavailable.');
      await tx('jarvis_models').where({ provider_key: key }).update({ enabled: false });
      await tx('jarvis_system').increment('version');
    });
  }

  @Post('providers/:vendor/prompt')
  @HttpCode(200)
  async prompt(
    @Res({ passthrough: true }) response: Response,
    @Req() req: AuthenticatedRequest,
    @Param('vendor') raw: string,
    @Body() body: unknown,
  ) {
    const provider = validate(vendorId, raw);
    const { model, prompt } = validate(
      z.strictObject({ model: z.string().min(1).max(160), prompt: z.string().trim().min(1).max(2000) }),
      body,
    );
    const requestId = randomUUID();
    const snapshot = await change(
      this.db,
      req,
      'provider.prompt',
      provider,
      async (tx, owner) => {
        if (!owner) throw denied();
        const row = await tx('jarvis_providers').where({ key: provider, enabled: true }).first('updated_at');
        if (!row) throw conflict('Provider unavailable.');
        const approved = await tx('jarvis_models')
          .where({ provider_key: provider, model_id: model, enabled: true })
          .first('model_id');
        if (!approved) throw conflict('Choose an enabled model from Model Library.');
        return { at: row.updated_at, version: (await tx('jarvis_system').first('version')).version };
      },
      { model, request_id: requestId, result: 'started' },
    );
    const result = await this.runProbe(
      response,
      req,
      requestId,
      { provider, model },
      prompt,
      'version' in snapshot ? snapshot.version : undefined,
    );
    if ('at' in snapshot)
      await this.db('jarvis_providers')
        .where({ key: provider, updated_at: snapshot.at })
        .update({ inference_at: new Date() });
    return result;
  }

  // Authorization is committed before the network call. A second append-only event
  // records the outcome, including failures before a ledger reservation exists.
  private async runProbe(
    response: Response,
    req: AuthenticatedRequest,
    requestId: string,
    target: Parameters<BrainService['probe']>[2],
    prompt: string,
    version?: number,
  ) {
    const started = Date.now();
    const userId = req.identity.userId;
    const route = typeof target === 'string';
    const record = (detail: object) =>
      audit(this.db, userId, route ? 'route.prompt' : 'provider.prompt', route ? target : target.provider, {
        ...(!route && { model: target.model }),
        request_id: requestId,
        ...detail,
      });
    let result;
    try {
      result = await withinRequest(response, 120000, (signal) =>
        this.brain.probe(userId, requestId, target, prompt, signal, version),
      );
    } catch (e) {
      const failure = e instanceof AiFailure ? e : undefined;
      await record({
        result: failure?.code === 'AI_CANCELLED' ? 'cancelled' : 'failed',
        error_code: failure?.code ?? 'UNEXPECTED_ERROR',
        trace_id: failure?.traceId,
      });
      throw new ApiError(
        409,
        failure?.code ?? 'CONFLICT',
        failure?.adminHint ??
          failure?.message ??
          'Unable to verify the provider. Check Request Logs before retrying.',
        undefined,
        failure?.traceId,
      );
    }
    await record({ result: 'success', trace_id: result.traceId, responded_by: result.model.id });
    return { ...result, latency: Date.now() - started };
  }

  @Post('routes/:purpose/prompt')
  @HttpCode(200)
  async routePrompt(
    @Res({ passthrough: true }) response: Response,
    @Req() req: AuthenticatedRequest,
    @Param('purpose') raw: string,
    @Body() body: unknown,
  ) {
    const purpose = validate(z.enum(['default', ...purposes]), raw);
    const { prompt, version } = validate(
      z.strictObject({ prompt: z.string().trim().min(1).max(2000), version: z.number().int() }),
      body,
    );
    const requestId = randomUUID();
    await change(
      this.db,
      req,
      'route.prompt',
      purpose,
      async (tx, owner) => {
        if (!owner) throw denied();
        if ((await tx('jarvis_system').first('version')).version !== version)
          throw conflict('Route changed. Refresh before testing.');
      },
      { request_id: requestId, result: 'started' },
    );
    return this.runProbe(response, req, requestId, purpose, prompt, version);
  }

  @Put('routes/:purpose')
  route(@Req() req: AuthenticatedRequest, @Param('purpose') raw: string, @Body() body: unknown) {
    const purpose = validate(z.enum(['default', ...purposes]), raw);
    const { route, version } = validate(
      z.strictObject({ route: reference, version: z.number().int().optional() }),
      body,
    );
    return change(
      this.db,
      req,
      'route.changed',
      purpose,
      async (tx, owner) => {
        if (!owner) throw denied();
        const state = await tx('jarvis_system').first('routes', 'version');
        if (version !== undefined && version !== state.version)
          throw conflict('Configuration changed. Reload before saving.');
        const routes = state.routes;
        if (typeof route !== 'string') {
          const entries = [route, ...ordered(route)];
          if (new Set(entries.map((t) => t.provider + '|' + t.model)).size !== entries.length)
            throw conflict('Choose distinct models.');
          if ((route.maxAttempts ?? 1) > entries.length)
            throw conflict('Maximum attempts exceeds the number of models.');
          for (const choice of entries) {
            const row = await tx('jarvis_models as m')
              .join('jarvis_providers as p', 'p.key', 'm.provider_key')
              .where({ 'p.key': choice.provider, 'm.model_id': choice.model, 'm.enabled': true, 'p.enabled': true })
              .whereNull('p.retired_at')
              .first('m.capabilities', 'm.max_output_tokens');
            if (
              !row ||
              (route.maxOutputTokens ?? 0) > row.max_output_tokens ||
              !compatible(purpose, row.capabilities)
            )
              throw conflict('Choose an enabled, compatible model and check output limits.');
          }
          routes[purpose] = { ...route, fallback: undefined, fallbacks: ordered(route) };
        } else if (route === 'inherit') delete routes[purpose];
        else routes[purpose] = route;
        await tx('jarvis_system').update({ routes, version: tx.raw('version+1') });
      },
      { route },
    );
  }
}
