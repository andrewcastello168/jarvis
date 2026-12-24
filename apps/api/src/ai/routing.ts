import { z } from 'zod';
import type { AiFailure } from './contracts.js';
import type { Route, Target } from '../admin/runtime.js';

export const conditions = [
  'PROVIDER_AUTH',
  'PROVIDER_BUSY',
  'PROVIDER_SATURATED',
  'PROVIDER_RATE_LIMITED',
  'PROVIDER_MODEL',
  'PROVIDER_BALANCE',
  'PROVIDER_UNAVAILABLE',
] as const;
export type Condition = (typeof conditions)[number];

export function ordered(route: Exclude<Route, 'off'>): (Target & { enabled?: boolean })[] {
  return route.fallbacks ?? (route.fallback ? [route.fallback] : []);
}

export function nextModel(route: Exclude<Route, 'off'>, attempt: number, failure: AiFailure) {
  if (!failure.unbilled || !(route.conditions ?? conditions).some((code) => code === failure.code)) return;
  if (route.maxAttempts && attempt >= route.maxAttempts) return;
  return ordered(route).filter((t) => t.enabled !== false)[attempt - 1];
}

export const routeSettings = {
  temperature: z.number().min(0).max(2).optional(),
  maxOutputTokens: z.number().int().min(64).max(8192).optional(),
  timeoutMs: z.number().int().min(250).max(120000).optional(),
  maxAttempts: z.number().int().min(1).max(10).optional(),
  conditions: z
    .array(z.enum(conditions))
    .max(conditions.length)
    .refine((a) => new Set(a).size === a.length)
    .optional(),
};
