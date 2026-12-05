import { z } from 'zod';

const schema = z.object({
  JARVIS_TOPIC_SCHEDULER: z.enum(['true','false']).default('false'),
  JARVIS_TOPIC_IMMEDIATE_MS: z.coerce.number().int().min(0).max(9000).default(9000),
  JARVIS_TOPIC_TICK_MS: z.coerce.number().int().min(1000).max(300000).default(15000),
  JARVIS_WEB_SEARCH_MODE: z.enum(['disabled','mock','brave']).default('disabled'),
  JARVIS_BRAVE_SEARCH_KEY: z.string().trim().max(256).regex(/^[\x21-\x7e]*$/).default(''),
  JARVIS_SEARCH_DAILY_LIMIT: z.coerce.number().int().min(0).max(10000).default(40),
  JARVIS_SEARCH_ACCOUNT_LIMIT: z.coerce.number().int().min(0).max(1000).default(8),
  JARVIS_TOPIC_SEARCH_QUERIES: z.coerce.number().int().min(1).max(4).default(3),
  JARVIS_TOPIC_SOURCE_LIMIT: z.coerce.number().int().min(1).max(5).default(5),
  JARVIS_TOPIC_NEW_LIMIT: z.coerce.number().int().min(1).max(100).default(20),
  JARVIS_TOPIC_TRUSTED_HOSTS: z.string().max(4000).default(''),
});

export function topicConfig(env: NodeJS.ProcessEnv) {
  const v = schema.parse(env);
  const trusted = v.JARVIS_TOPIC_TRUSTED_HOSTS.split(',').map(value => value.trim().toLowerCase()).filter(Boolean);
  if (trusted.some(host => !/^(?:[a-z0-9-]+\.)+[a-z0-9-]+$/.test(host))) throw new Error('Invalid JARVIS_TOPIC_TRUSTED_HOSTS');
  return { enabled: v.JARVIS_TOPIC_SCHEDULER === 'true', tickMs: v.JARVIS_TOPIC_TICK_MS, immediateMs: v.JARVIS_TOPIC_IMMEDIATE_MS, mode: v.JARVIS_WEB_SEARCH_MODE,
    key: v.JARVIS_BRAVE_SEARCH_KEY, daily: v.JARVIS_SEARCH_DAILY_LIMIT, accountDaily: v.JARVIS_SEARCH_ACCOUNT_LIMIT,
    queries: v.JARVIS_TOPIC_SEARCH_QUERIES, sourceLimit: v.JARVIS_TOPIC_SOURCE_LIMIT, newLimit: v.JARVIS_TOPIC_NEW_LIMIT, trusted };
}
