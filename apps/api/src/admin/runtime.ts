import { z } from 'zod';
import type { Knex } from 'knex';
import type { Config } from '../config.js';
import { type Model, type Purpose, modelSchema } from '../ai/config.js';
import { InferHubProvider, type ProviderOptions } from '../ai/providers.js';
import { unseal } from './security.js';

export const vendors = z.enum(['inferhub', 'openai', 'google', 'anthropic']);
export const vendorId = z.union([vendors, z.string().regex(/^custom-[a-z0-9-]{1,25}$/)]);
export const credential = z
  .string()
  .trim()
  .min(12)
  .max(4096)
  .regex(/^[!-~]+$/);
export type Target = { provider: string; model: string };
export type Route =
  | (Target & {
      fallback?: Target;
      fallbacks?: (Target & { enabled?: boolean })[];
      conditions?: import('../ai/routing.js').Condition[];
      timeoutMs?: number;
      maxAttempts?: number;
      temperature?: number;
      maxOutputTokens?: number;
    })
  | 'off';
export type ManagedModel = {
  provider: string;
  model: Model;
  name: string;
  credential?: string;
  options?: ProviderOptions;
};
export type Management = {
  available: boolean;
  version: number;
  registration: boolean;
  allowByok: boolean;
  routes: Partial<Record<Purpose | 'default', Route>>;
  models: ManagedModel[];
};
export const initialManagement = (): Management => ({
  available: false,
  version: -1,
  registration: true,
  allowByok: false,
  routes: {},
  models: [],
});

export function managedProvider(
  config: Config,
  vendor: string,
  encrypted?: string,
  owner?: string,
  options?: ProviderOptions,
) {
  const key = (owner ? vendors : vendorId).parse(vendor);
  const secret = encrypted
    ? unseal(config.credentialKey, owner ? 'user/' + owner + '/' + key : 'provider/' + key, encrypted)
    : !owner && key === 'inferhub'
      ? config.ai.key
      : undefined;
  return new InferHubProvider(secret, fetch, key, options);
}

export function readModel(row: Record<string, unknown>) {
  return modelSchema.parse({
    id: row.model_id,
    name: row.name,
    enabled: row.enabled,
    ...(row.capabilities as object),
    maxOutputTokens: row.max_output_tokens,
    maxInputTokens: row.max_input_tokens,
    timeoutMs: row.timeout_ms,
    inputMicrosPerMillion: Number(row.input_price_micros_per_million),
    outputMicrosPerMillion: Number(row.output_price_micros_per_million),
    cachedMicrosPerMillion:
      row.cached_price_micros_per_million == null ? undefined : Number(row.cached_price_micros_per_million),
  });
}

// Every API instance observes the durable policy version. Only a version change reloads the catalog.
export async function refreshManagement(db: Knex, config: Config) {
  const state = await db('jarvis_system').first('settings', 'version', 'routes', 'lapse_config');
  if (state.version <= config.management.version) return;
  const rows = await db('jarvis_models as m')
    .join('jarvis_providers as p', 'p.key', 'm.provider_key')
    .where({ 'p.enabled': true, 'm.enabled': true })
    .whereNot('p.key', 'mock')
    .whereNull('p.retired_at')
    .select('m.*', 'p.credential', 'p.options', 'p.name as provider_name');
  if (state.version <= config.management.version) return;
  if (state.lapse_config && config.plugins.key && config.credentialKey) {
    const { origin, client, redirect, secret } = state.lapse_config;
    config.plugins.oauth = {
      origin,
      client,
      redirect,
      secret: unseal(config.credentialKey, 'lapse/' + origin + '/' + client, secret),
    };
    config.plugins.mode = 'live';
    config.plugins.mockWrites = false;
  }
  const settings = state.settings;
  config.management = {
    available: true,
    version: state.version,
    routes: state.routes,
    allowByok: settings.allowByok ?? false,
    registration: settings.registration ?? true,
    models: rows.map((row) => ({
      model: readModel(row),
      credential: row.credential,
      options: row.options,
      provider: row.provider_key,
      name: row.provider_name,
    })),
  };
  if (settings.recommendations != null) {
    config.interests.target = settings.recommendations;
    config.interests.followLimit = settings.followLimit;
    config.ai.recommendationDaily = settings.aiRequests;
    config.proactive.automaticPerDay = settings.briefings;
  }
}
