import { initialManagement } from './admin/runtime.js';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { z } from 'zod';
import { readAiConfig } from './ai/config.js';
import { readProactiveConfig } from './proactive/config.js';
import { readPluginConfig } from './plugins/config.js';
import { topicConfig } from './topics/config.js';
import { readRadarConfig } from './radar/config.js';
import { readDiscoveryConfig } from './discovery/config.js';

const schema = z.object({
  JARVIS_CRON_SECRET: z.string().regex(/^[a-fA-F0-9]{64}$/).optional(),
  JARVIS_CREDENTIAL_KEY: z.string().regex(/^[a-fA-F0-9]{64}$/).optional(),
  JARVIS_JWT_SECRET: z.string().regex(/^[a-fA-F0-9]{64}$/),
  JARVIS_ACCESS_TTL_SECONDS: z.coerce.number().int().min(1).max(3600).default(900),
  JARVIS_REFRESH_TTL_SECONDS: z.coerce.number().int().min(60).max(7776000).default(2592000),
  JARVIS_API_HOST: z.enum(['127.0.0.1', '0.0.0.0']).default('127.0.0.1'),
  JARVIS_API_PORT: z.coerce.number().int().min(1024).max(65535).default(3100),
  JARVIS_INTEREST_RECOMMENDATION_TARGET: z.coerce.number().int().min(3).max(12).default(10),
  JARVIS_FOLLOW_LIMIT: z.coerce.number().int().min(1).max(40).default(30),
  JARVIS_INTEREST_CACHE_HOURS: z.coerce.number().int().min(1).max(720).default(168),
  JARVIS_INTEREST_INPUT_MAX: z.coerce.number().int().min(24).max(80).default(80),
  JARVIS_CONTEXT_TOKENS: z.coerce.number().int().min(0).max(8192).default(2400),
  JARVIS_WEB_ORIGINS: z.string().default('http://localhost:8088,http://127.0.0.1:8088,http://127.0.0.1:8092'),
});

export function readConfig(env: NodeJS.ProcessEnv = process.env) {
  const result = schema.safeParse(env);
  if (!result.success) {
    throw new Error(`Invalid JARVIS environment: ${result.error.issues.map(issue => issue.path.join('.')).join(', ')}`);
  }
  const value = result.data;
  const webOrigins = [...new Set(value.JARVIS_WEB_ORIGINS.split(',').map(origin => origin.trim()).filter(Boolean))];
  for (const origin of webOrigins) {
    let url: URL;
    try { url = new URL(origin); } catch { throw new Error('Invalid JARVIS_WEB_ORIGINS'); }
    const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
    if (origin !== url.origin || (url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback))) {
      throw new Error('JARVIS_WEB_ORIGINS requires exact HTTPS origins or loopback HTTP origins');
    }
  }
  const serverless = env.VERCEL === '1' || env.NODE_ENV === 'production';
  if ((serverless || (env === process.env && !['development', 'test'].includes(env.NODE_ENV ?? ''))) && [env.JARVIS_AI_MODE, env.JARVIS_WEB_SEARCH_MODE, env.JARVIS_PUSH_MODE, env.JARVIS_LAPSE_MODE].includes('mock')) {
    throw new Error('Mock services are restricted to development and tests.');
  }
  return {
    management: initialManagement(),
    serverless, cronSecret: value.JARVIS_CRON_SECRET,
    credentialKey: value.JARVIS_CREDENTIAL_KEY ? Buffer.from(value.JARVIS_CREDENTIAL_KEY, 'hex') : undefined,
    jwtSecret: Buffer.from(value.JARVIS_JWT_SECRET, 'hex'),
    accessTtl: value.JARVIS_ACCESS_TTL_SECONDS,
    refreshTtl: value.JARVIS_REFRESH_TTL_SECONDS,
    host: value.JARVIS_API_HOST,
    port: value.JARVIS_API_PORT,
    webOrigins,
    interests: { followLimit: value.JARVIS_FOLLOW_LIMIT, target: value.JARVIS_INTEREST_RECOMMENDATION_TARGET, cacheHours: value.JARVIS_INTEREST_CACHE_HOURS,
      inputMax: value.JARVIS_INTEREST_INPUT_MAX },
    contextTokens: value.JARVIS_CONTEXT_TOKENS,
    ai: readAiConfig(env),
    discovery: { ...readDiscoveryConfig(env), ...(serverless && { enabled: false }) },
    radar: { ...readRadarConfig(env), ...(serverless && { enabled: false }) },
    topics: { ...topicConfig(env), ...(serverless && { enabled: false }) },
    proactive: { ...readProactiveConfig(env), ...(serverless && { enabled: false }) },
    plugins: readPluginConfig(env),
  };
}

// Opt-in local process. Database schedules, consent and provider settings still apply.
export function readNewsConfig(env: NodeJS.ProcessEnv) {
  if (env.NODE_ENV === 'production' || env.VERCEL === '1') {
    throw new Error('Use the signed Cron jobs for production. dev:news runs local workers only.');
  }
  const local = { ...env };
  for (const key of ['JARVIS_AI_MODE', 'JARVIS_WEB_SEARCH_MODE', 'JARVIS_PUSH_MODE', 'JARVIS_LAPSE_MODE']) {
    if (local[key] === 'mock') local[key] = 'disabled';
  }
  return readConfig({
    ...local,
    JARVIS_DISCOVERY_SCHEDULER: 'true',
    JARVIS_TOPIC_SCHEDULER: 'true',
    JARVIS_RADAR_SCHEDULER: 'true',
    JARVIS_PROACTIVE_SCHEDULER: 'true',
  });
}

export function loadRootEnv() {
  const filename = resolve(import.meta.dirname, '../../../.env');
  if (existsSync(filename)) process.loadEnvFile(filename);
}

export function loadApiEnv() {
  const filename = resolve(import.meta.dirname, '../.env');
  if (existsSync(filename)) process.loadEnvFile(filename);
  loadRootEnv();
}

export type Config = ReturnType<typeof readConfig>;
export const CONFIG = Symbol('JARVIS_CONFIG');
export const DB = Symbol('JARVIS_DB');
