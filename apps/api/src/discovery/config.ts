import { z } from 'zod';

const schema = z.object({
  JARVIS_DISCOVERY_SCHEDULER: z.enum(['true', 'false']).default('false'),
  JARVIS_DISCOVERY_TICK_MS: z.coerce.number().int().min(1000).max(300000).default(10000),
  JARVIS_DISCOVERY_BATCH_SIZE: z.coerce.number().int().min(1).max(20).default(8),
  JARVIS_DISCOVERY_CONCURRENCY: z.coerce.number().int().min(1).max(8).default(3),
  JARVIS_DISCOVERY_TIMEOUT_MS: z.coerce.number().int().min(100).max(20000).default(6500),
  JARVIS_DISCOVERY_MAX_BYTES: z.coerce.number().int().min(1024).max(2097152).default(786432),
  JARVIS_DISCOVERY_HOST_GAP_MS: z.coerce.number().int().min(1000).max(60000).default(3000),
  JARVIS_DISCOVERY_LOG_DAYS: z.coerce.number().int().min(1).max(90).default(14),
});

export function readDiscoveryConfig(env: NodeJS.ProcessEnv) {
  const parsed = schema.safeParse(env);
  if (!parsed.success) throw new Error(`Invalid Discovery environment: ${parsed.error.issues.map(issue => issue.path.join('.')).join(', ')}`);
  const value = parsed.data;
  return {
    enabled: value.JARVIS_DISCOVERY_SCHEDULER === 'true', tickMs: value.JARVIS_DISCOVERY_TICK_MS,
    batchSize: value.JARVIS_DISCOVERY_BATCH_SIZE, concurrency: value.JARVIS_DISCOVERY_CONCURRENCY,
    timeoutMs: value.JARVIS_DISCOVERY_TIMEOUT_MS, maxBytes: value.JARVIS_DISCOVERY_MAX_BYTES,
    hostGapMs: value.JARVIS_DISCOVERY_HOST_GAP_MS, logDays: value.JARVIS_DISCOVERY_LOG_DAYS,
  };
}

export type DiscoveryConfig = ReturnType<typeof readDiscoveryConfig>;
