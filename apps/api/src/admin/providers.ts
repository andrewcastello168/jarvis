import { Body, Controller, Get, HttpCode, Inject, Param, Post, Put, Req, UseGuards } from '@nestjs/common';
import type { Knex } from 'knex';
import { z } from 'zod';
import { BrainService } from '../ai/service';
import { modelSchema, purposes } from '../ai/config';
import { AccessGuard } from '../auth';
import { CONFIG, DB, type Config } from '../config';
import { type AuthenticatedRequest, validate } from '../http';
import { AdminGuard, change } from './access';
import { credential, managedProvider, readModel, vendors, type Route } from './runtime';
import { conflict, denied, seal } from './security';

const providerInput = z.strictObject({
  name: z.string().trim().min(1).max(80),
  enabled: z.boolean(),
  key: credential.optional(),
  models: z
    .array(
      modelSchema.refine(
        (model) =>
          model.inputMicrosPerMillion > 0 &&
          model.outputMicrosPerMillion > 0 &&
          !model.id.startsWith('mock/') &&
          model.enabled,
      ),
    )
    .min(1)
    .max(50),
});
const routeInput = z.strictObject({ provider: vendors, model: z.string().max(160) });
const reference = z.union([routeInput, z.literal('off'), z.literal('inherit')]);
const compatible = (purpose: string, model: { streaming: boolean; structuredOutput: boolean }) =>
  purpose === 'default'
    ? model.streaming && model.structuredOutput
    : purpose === 'assistant_chat'
      ? model.streaming
      : model.structuredOutput;

@Controller('admin/ai')
@UseGuards(AccessGuard, AdminGuard)
export class ProviderController {
  constructor(
    @Inject(DB) private readonly db: Knex,
    @Inject(CONFIG) private readonly config: Config,
    private readonly brain: BrainService,
  ) {}

  @Get()
  async catalog() {
    const providers = await this.db('jarvis_providers').whereIn('key', vendors.options).orderBy('name');
    const models = await this.db('jarvis_models').where({ enabled: true }).orderBy('model_id');
    const { routes } = await this.db('jarvis_system').first('routes');
    return {
      vendors: vendors.options,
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
      routes,
      encryption: !!this.config.credentialKey,
      environment: this.config.ai.mode === 'inferhub' ? this.config.ai.routes : {},
      providers: providers.map((row) => ({
        key: row.key,
        name: row.name,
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
    const vendor = validate(vendors, raw);
    const input = validate(providerInput, body);
    if (
      new Set(input.models.map((row) => row.id)).size !== input.models.length ||
      input.models.some((row) => (vendor === 'inferhub' ? !row.id.includes('/') : row.id.includes('/')))
    )
      throw conflict('Check model IDs for this provider.');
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
        const encrypted = input.key
          ? seal(this.config.credentialKey, 'provider/' + vendor, input.key)
          : current?.credential;
        if (input.enabled && !encrypted && !(vendor === 'inferhub' && this.config.ai.key))
          throw conflict('Add a credential before enabling this provider.');
        const { routes } = await tx('jarvis_system').first('routes');
        for (const [purpose, route] of Object.entries(routes as Record<string, Route>)) {
          if (route === 'off' || route.provider !== vendor) continue;
          const model = input.models.find((row) => row.id === route.model);
          if (!input.enabled || !model || !compatible(purpose, model)) throw conflict('Update dependent routes first.');
        }
        await tx('jarvis_providers')
          .insert({
            key: vendor,
            name: input.name,
            enabled: input.enabled,
            managed: true,
            tested_at: null,
            test_ok: null,
            credential: encrypted ?? null,
            secret_ref: encrypted ? 'encrypted' : (current?.secret_ref ?? null),
            updated_at: new Date(),
          })
          .onConflict('key')
          .merge();
        await tx('jarvis_models').where({ provider_key: vendor }).update({ enabled: false });
        await tx('jarvis_models')
          .insert(
            input.models.map((model) => ({
              provider_key: vendor,
              model_id: model.id,
              name: model.name,
              enabled: true,
              capabilities: {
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
      { models: input.models.map((row) => row.id), enabled: input.enabled, rotated: !!input.key },
    );
  }

  @Post('providers/:vendor/test')
  @HttpCode(200)
  async test(@Req() req: AuthenticatedRequest, @Param('vendor') raw: string) {
    const vendor = validate(vendors, raw);
    const result = await change(this.db, req, 'provider.checked', vendor, async (tx, owner) => {
      if (!owner) throw denied();
      const row = await tx('jarvis_providers').where({ key: vendor, enabled: true }).forUpdate().first();
      if (!row) throw conflict('Save and enable the provider first.');
      const provider = managedProvider(this.config, vendor, row.credential);
      if (!provider.available) throw conflict('Missing credential.');
      const catalog = await provider.discover(AbortSignal.timeout(6000)).catch(() => null);
      const models = await tx('jarvis_models')
        .where({ provider_key: vendor, enabled: true })
        .pluck<string[]>('model_id');
      const missing = models.filter((id) => !catalog?.some((item) => item.id === id));
      const ok = !!catalog && !missing.length;
      await tx('jarvis_providers').where({ key: vendor }).update({ tested_at: new Date(), test_ok: ok });
      return { available: catalog?.length ?? 0, missing, failed: !catalog };
    });
    if (!('available' in result) || result.failed)
      throw conflict('Catalog request failed. Check the key and provider.');
    return result;
  }

  @Put('routes/:purpose')
  route(@Req() req: AuthenticatedRequest, @Param('purpose') raw: string, @Body() body: unknown) {
    const purpose = validate(z.enum(['default', ...purposes]), raw);
    const { route } = validate(z.strictObject({ route: reference }), body);
    return change(
      this.db,
      req,
      'route.changed',
      purpose,
      async (tx, owner) => {
        if (!owner) throw denied();
        if (typeof route !== 'string') {
          const row = await tx('jarvis_models as m')
            .join('jarvis_providers as p', 'p.key', 'm.provider_key')
            .where({ 'p.key': route.provider, 'm.model_id': route.model, 'm.enabled': true, 'p.enabled': true })
            .first('m.capabilities');
          if (!row || !compatible(purpose, row.capabilities)) throw conflict('Choose an enabled, compatible model.');
        }
        const { routes } = await tx('jarvis_system').first('routes');
        if (route === 'inherit') delete routes[purpose];
        else routes[purpose] = route;
        await tx('jarvis_system').update({ routes, version: tx.raw('version+1') });
      },
      { route },
    );
  }
}
