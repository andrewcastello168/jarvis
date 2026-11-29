import { z } from 'zod';

const schema = z.object({
  JARVIS_LAPSE_MODE: z.enum(['disabled','mock','live']).default('disabled'),
  JARVIS_LAPSE_MOCK_WRITES: z.enum(['true','false']).default('false'),
  JARVIS_PLUGIN_KEY: z.string().regex(/^(?:[a-fA-F0-9]{64})?$/).default(''),
  JARVIS_PLUGIN_REQUESTS_PER_MINUTE: z.coerce.number().int().min(1).max(30).default(12),
});

export function readPluginConfig(env: NodeJS.ProcessEnv) {
  const value = schema.safeParse(env);
  if (!value.success) throw new Error('Invalid plugin environment: ' + value.error.issues.map(issue => issue.path.join('.')).join(', '));
  const data = value.data;
  return { mode: data.JARVIS_LAPSE_MODE, mockWrites: data.JARVIS_LAPSE_MOCK_WRITES === 'true',
    key: data.JARVIS_PLUGIN_KEY ? Buffer.from(data.JARVIS_PLUGIN_KEY, 'hex') : null, attempts: data.JARVIS_PLUGIN_REQUESTS_PER_MINUTE };
}
