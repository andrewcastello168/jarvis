import { z } from 'zod';

const schema = z.object({
  JARVIS_RADAR_SCHEDULER: z.enum(['true', 'false']).default('false'),
  JARVIS_RADAR_TICK_MS: z.coerce.number().int().min(1000).max(300000).default(15000),
  JARVIS_RADAR_INTERVAL_MINUTES: z.coerce.number().int().min(30).max(1440).default(60),
  JARVIS_RADAR_RUNS_PER_DAY: z.coerce.number().int().min(1).max(48).default(24),
  JARVIS_RADAR_AI_ENABLED: z.enum(['true', 'false']).default('false'),
  JARVIS_RADAR_AI_RUNS_PER_DAY: z.coerce.number().int().min(1).max(8).default(1),
  JARVIS_RADAR_MAX_CANDIDATES: z.coerce.number().int().min(1).max(32).default(16),
  JARVIS_RADAR_MAX_BATCHES: z.coerce.number().int().min(1).max(4).default(2),
  JARVIS_RADAR_THRESHOLD: z.coerce.number().int().min(1).max(100).default(70),
});

export function readRadarConfig(env: NodeJS.ProcessEnv) {
  const parsed = schema.safeParse(env);
  if (!parsed.success) throw new Error(`Invalid Radar environment: ${parsed.error.issues.map(issue => issue.path.join('.')).join(', ')}`);
  const value = parsed.data;
  return {
    enabled: value.JARVIS_RADAR_SCHEDULER === 'true', tickMs: value.JARVIS_RADAR_TICK_MS,
    intervalMs: value.JARVIS_RADAR_INTERVAL_MINUTES * 60000, runsPerDay: value.JARVIS_RADAR_RUNS_PER_DAY,
    aiEnabled: value.JARVIS_RADAR_AI_ENABLED === 'true', aiRunsPerDay: value.JARVIS_RADAR_AI_RUNS_PER_DAY,
    maxCandidates: value.JARVIS_RADAR_MAX_CANDIDATES, maxBatches: value.JARVIS_RADAR_MAX_BATCHES, threshold: value.JARVIS_RADAR_THRESHOLD,
  };
}

export type RadarConfig = ReturnType<typeof readRadarConfig>;
