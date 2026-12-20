import { z } from 'zod';

export const clock = z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/, 'Enter a local time in HH:MM format.');
export const notificationPreferencesPatch = z.strictObject({
  briefing: z.boolean(), reminders: z.boolean(), briefingTime: clock, quietStart: clock, quietEnd: clock,
  radarAlerts: z.boolean(), personalInsights: z.boolean(), push: z.boolean(), maxDailyAlerts: z.number().int().min(0).max(4),
  briefingAiConsent: z.boolean(), lockScreenPreview: z.boolean(), skipQuietBriefing: z.boolean(),
}).partial();
export const notificationDefaults = {
  briefing: false, reminders: false, briefingTime: '07:00', quietStart: '22:00', quietEnd: '07:00',
  radarAlerts: false, personalInsights: false, push: false, maxDailyAlerts: 2,
  briefingAiConsent: false, lockScreenPreview: false, skipQuietBriefing: true,
};
export type NotificationPreferences = typeof notificationDefaults;

const envSchema = z.object({
  JARVIS_PROACTIVE_SCHEDULER: z.enum(['true', 'false']).default('false'),
  JARVIS_PROACTIVE_TICK_MS: z.coerce.number().int().min(1000).max(300_000).default(30_000),
  JARVIS_AUTO_BRIEFINGS_PER_DAY: z.coerce.number().int().min(0).max(1).default(1),
  JARVIS_PROACTIVE_BATCH: z.coerce.number().int().min(1).max(20).default(5),
  JARVIS_PROACTIVE_ALERT_THRESHOLD: z.coerce.number().int().min(75).max(100).default(90),
  JARVIS_BRIEFING_AI_ENABLED: z.enum(['true', 'false']).default('false'),
  JARVIS_PUSH_MODE: z.enum(['disabled', 'mock', 'expo']).default('disabled'),
  JARVIS_PUSH_KEY: z.string().trim().regex(/^(?:[0-9a-fA-F]{64})?$/).default(''),
  JARVIS_EXPO_PUSH_ACCESS_TOKEN: z.string().trim().regex(/^[\x21-\x7e]{0,512}$/).default(''),
});
export function readProactiveConfig(env: NodeJS.ProcessEnv) {
  const result = envSchema.safeParse(env);
  if (!result.success) throw new Error('Invalid proactive environment: ' + result.error.issues.map(issue => issue.path.join('.')).join(', '));
  const value = result.data;
  return {
    enabled: value.JARVIS_PROACTIVE_SCHEDULER === 'true', tickMs: value.JARVIS_PROACTIVE_TICK_MS, batch: value.JARVIS_PROACTIVE_BATCH,
    automaticPerDay: value.JARVIS_AUTO_BRIEFINGS_PER_DAY,
    briefingAiEnabled: value.JARVIS_BRIEFING_AI_ENABLED === 'true',
    threshold: value.JARVIS_PROACTIVE_ALERT_THRESHOLD, pushMode: value.JARVIS_PUSH_MODE,
    pushKey: value.JARVIS_PUSH_KEY ? Buffer.from(value.JARVIS_PUSH_KEY, 'hex') : null, expoAccessToken: value.JARVIS_EXPO_PUSH_ACCESS_TOKEN,
  };
}
