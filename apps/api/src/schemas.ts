import { z } from 'zod';
import { notificationPreferencesPatch } from './proactive/config.js';

export const uuid = z.uuid();
const label = (max: number) => z.string().trim().min(1).max(max);
const priority = z.number().int().min(1).max(5);
export const languages = ['English', 'Bahasa Indonesia', 'Español', 'Français', '日本語'] as const;
export const occupationStatus = z.enum(['working', 'student', 'self_employed', 'seeking', 'other']);
export const timezone = label(80).refine(value => {
  if (/^[+-]/.test(value)) return false;
  try { new Intl.DateTimeFormat('en', { timeZone: value }); return true; }
  catch { return false; }
}, 'Enter a valid timezone.').transform(value => value.includes('/') ? value
  : new Intl.DateTimeFormat('en', { timeZone: value }).resolvedOptions().timeZone);
export const credentials = z.strictObject({
  email: z.string().trim().toLowerCase().max(254).pipe(z.email()),
  password: z.string().min(8).max(128),
  deviceLabel: label(80).optional(),
});
export const registration = credentials.extend({ displayName: label(64) });
export const refreshBody = z.strictObject({ refreshToken: z.string().max(100).optional() });
export const otherInterests = z.array(label(80)).max(12).transform(items =>
  [...new Map(items.map(item => [normalizeTopic(item), item])).values()]);
export const profilePatch = z.strictObject({
  otherInterests: otherInterests.optional(), deviceSync: z.literal(true).optional(),
  timezoneAuto: z.boolean().optional(), occupationStatus: occupationStatus.nullable().optional(),
  displayName: label(64).optional(), occupation: label(120).nullable().optional(),
  industry: label(120).nullable().optional(), description: label(1000).nullable().optional(), language: z.enum(languages).optional(), timezone: timezone.optional(),
});
export const topicSchema = label(80).refine(value => normalizeTopic(value).length <= 240, 'This topic is too long.');
export const watchTopic = topicSchema.refine(value => /[\p{L}\p{N}]/u.test(value), 'Enter a topic name.');
export const interestCreate = z.strictObject({ topic: topicSchema, priority: priority.optional() });
export const interestPatch = interestCreate.partial().extend({ active: z.boolean().optional() });
export const goalCreate = z.strictObject({
  title: label(120), description: label(1000).nullable().optional(), priority: priority.optional(),
  status: z.enum(['active', 'paused', 'completed']).optional(), targetDate: z.iso.date().nullable().optional(),
});
export const goalPatch = goalCreate.partial();
export const onboarding = z.strictObject({
  displayName: label(64), occupation: label(120).nullable().optional(), language: z.enum(languages), timezone,
  interests: z.array(topicSchema).max(30), goals: z.array(label(120)).max(30), watchlist: z.array(watchTopic).max(8).default([]),
}).refine(value => new Set(value.interests.map(normalizeTopic)).size === value.interests.length, {
  path: ['interests'], message: 'Each interest must be unique.',
});
export const preferencesPatch = z.strictObject({
  deliveryZone: timezone.optional(),
  theme: z.enum(['dark', 'light', 'system']).optional(),
  notifications: notificationPreferencesPatch.optional(),
  discovery: z.strictObject({ explore: z.boolean().optional() }).optional(),
  privacy: z.strictObject({
    personalization: z.boolean().optional(), interestAiConsent: z.boolean().optional(), radarAiConsent: z.boolean().optional(), sourceDiscoveryConsent: z.boolean().optional(), pluginRoutingAi: z.boolean().optional(), personalMemory:z.boolean().optional(), automaticMemory: z.boolean().optional(), memoryAutoConfirm: z.boolean().optional(),
    conversationRetentionDays: z.union([z.literal(30), z.literal(90), z.literal(365)]).optional(),
  }).optional(),
  voice: z.strictObject({ transcript: z.boolean().optional(), haptics: z.boolean().optional(), enabled: z.boolean().optional(),
    language: z.enum(['account', 'auto', 'en', 'id']).optional(), voiceId: z.string().trim().min(1).max(240).nullable().optional(),
    rate: z.number().min(0.75).max(1.25).optional(), autoPlayback: z.boolean().optional(), autoSubmit: z.boolean().optional(),
    continuous: z.boolean().optional(),
  }).optional(),
});

export function normalizeTopic(topic: string) {
  return topic.normalize('NFKC').trim().replace(/\s+/gu, ' ').toLowerCase();
}

export function calendarDate(value: Date | string | null) {
  if (!(value instanceof Date)) return value;
  return [value.getFullYear(), value.getMonth() + 1, value.getDate()].map((part, index) => String(part).padStart(index ? 2 : 4, '0')).join('-');
}
