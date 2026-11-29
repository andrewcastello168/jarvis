import { z } from 'zod';

const schema = z.object({
  JARVIS_STT_MODE: z.enum(['disabled', 'mock', 'openai']).default('disabled'),
  JARVIS_STT_OPENAI_KEY: z.string().trim().default(''),
  JARVIS_STT_MAX_BYTES: z.coerce.number().int().min(65536).max(4194304).default(2097152),
  JARVIS_STT_TIMEOUT_MS: z.coerce.number().int().min(1000).max(30000).default(20000),
  JARVIS_STT_USER_TURNS_PER_MINUTE: z.coerce.number().int().min(1).max(20).default(6),
  JARVIS_STT_APP_TURNS_PER_MINUTE: z.coerce.number().int().min(1).max(200).default(40),
  JARVIS_STT_USER_DAILY_SECONDS: z.coerce.number().int().min(1).max(3600).default(300),
  JARVIS_STT_APP_DAILY_SECONDS: z.coerce.number().int().min(1).max(86400).default(3600),
  JARVIS_STT_USER_DAILY_MICROS: z.coerce.number().int().min(0).max(10000000).default(45000),
  JARVIS_STT_APP_DAILY_MICROS: z.coerce.number().int().min(0).max(100000000).default(540000),
  JARVIS_STT_RESERVE_MICROS_PER_SECOND: z.coerce.number().int().min(75).max(10000).default(150),
});

export function readVoiceConfig(env: NodeJS.ProcessEnv) {
  const parsed = schema.safeParse(env);
  if (!parsed.success) throw new Error('Invalid voice environment: ' + parsed.error.issues.map(issue => issue.path.join('.')).join(', '));
  const value = parsed.data;
  if (value.JARVIS_STT_MODE === 'openai' && !/^[!-~]{20,512}$/u.test(value.JARVIS_STT_OPENAI_KEY)) {
    throw new Error('JARVIS_STT_OPENAI_KEY is required in openai mode');
  }
  return {
    mode: value.JARVIS_STT_MODE, key: value.JARVIS_STT_OPENAI_KEY, bytes: value.JARVIS_STT_MAX_BYTES,
    timeout: value.JARVIS_STT_TIMEOUT_MS, userRate: value.JARVIS_STT_USER_TURNS_PER_MINUTE,
    appRate: value.JARVIS_STT_APP_TURNS_PER_MINUTE, userSeconds: value.JARVIS_STT_USER_DAILY_SECONDS,
    appSeconds: value.JARVIS_STT_APP_DAILY_SECONDS, userMicros: value.JARVIS_STT_USER_DAILY_MICROS,
    appMicros: value.JARVIS_STT_APP_DAILY_MICROS, reserveMicros: value.JARVIS_STT_RESERVE_MICROS_PER_SECOND,
  };
}

export const voiceDefaults = {
  enabled: true, transcript: false, haptics: true, language: 'account' as const,
  voiceId: null, rate: 1, externalConsent: false,
};
