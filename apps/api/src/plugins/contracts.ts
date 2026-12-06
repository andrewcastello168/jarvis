import type { Knex } from 'knex';
import { z } from 'zod';
import { ApiError } from '../http';

export const scopes = ['items:read','items:create','items:update','items:renew','briefing:read'] as const;
export type Scope = typeof scopes[number];
const date = z.iso.date().refine(value => value >= '0001-01-01');
const kind = z.enum(['ALL', 'EXPIRATION', 'EVENT']).optional();
export const dateRange = z.strictObject({ kind, from: date, to: date, categoryId: z.number().int().min(1).max(2147483647).optional() }).refine(value =>
  value.to >= value.from && (Date.parse(value.to) - Date.parse(value.from)) / 86_400_000 <= 92,
'Choose a date range of at most 93 days.');
export const mockCategories = [{ id: 1, name: 'Subscriptions' }, { id: 2, name: 'Documents' }, { id: 3, name: 'Home' }];
export const mockMaster = [{ id: 101, mcId: 1, name: 'Domain renewal' }];
const text = z.string().trim().min(1).max(100).refine(value => !/[\p{Cc}\p{Cf}<>]/u.test(value));
const integer = z.number().int().min(1).max(2147483647);
const expiryType = z.enum(['ONCE', 'NEVER', 'RECURRING']);
const renewalMode = z.enum(['AUTOMATIC', 'MANUAL']);
const recurrence = z.number().int().min(0).max(999);
export const createArgs = z.strictObject({
  itemName: text.optional(), mcId: integer.optional(), miId: z.number().int().positive().max(Number.MAX_SAFE_INTEGER).optional(),
  expiryType, expiryDate: date.optional(), renewalMode: renewalMode.optional(),
  recurrenceYears: recurrence.optional(), recurrenceMonths: recurrence.optional(), recurrenceDays: recurrence.optional(),
}).superRefine((value, ctx) => {
  const parts = [value.recurrenceYears, value.recurrenceMonths, value.recurrenceDays];
  if (!value.miId && (!value.itemName || !value.mcId)) ctx.addIssue({ code: 'custom', message: 'A custom item needs a name and a category.' });
  if (value.miId && (value.itemName || value.mcId)) ctx.addIssue({ code: 'custom', message: 'A master item supplies its own name and category.' });
  if ((value.expiryType !== 'NEVER') !== !!value.expiryDate) ctx.addIssue({ code: 'custom', path: ['expiryDate'], message: 'Set a date for an expiring item.' });
  if (value.expiryType === 'RECURRING' ? !parts.some(part => !!part) : parts.some(part => part !== undefined) || !!value.renewalMode) {
    ctx.addIssue({ code: 'custom', message: 'Provide a positive interval only for recurring items.' });
  }
});
const updateArgs = z.strictObject({
  itemId: z.uuid(), version: z.uuid(), itemName: text.optional(), mcId: integer.optional(),
}).refine(value => !!(value.itemName || value.mcId), 'Choose at least one supported change.');
const renewArgs = z.strictObject({ itemId: z.uuid(), expected_expiry_date: date, new_expiry_date: date })
  .refine(value => value.new_expiry_date > value.expected_expiry_date, 'The new date must be later.');
const limit = z.number().int().min(1).max(20);
export const tools = {
  'lapse.items.list': { scope: 'items:read', write: false, label: 'List expiration items',
    args: z.strictObject({ kind, offset: z.number().int().min(0).max(100).default(0), limit: limit.default(12) }) },
  'lapse.items.get': { scope: 'items:read', write: false, label: 'Read an expiration item', args: z.strictObject({ itemId: z.uuid() }) },
  'lapse.items.upcoming': { scope: 'items:read', write: false, label: 'Find upcoming expirations', args: dateRange },
  'lapse.items.summary': { scope: 'items:read', write: false, label: 'Summarize a date range', args: dateRange },
  'lapse.items.create': { scope: 'items:create', write: true, label: 'Create expiration item', args: createArgs },
  'lapse.items.update': { scope: 'items:update', write: true, label: 'Update expiration item', args: updateArgs },
  'lapse.items.renew': { scope: 'items:renew', write: true, label: 'Confirm renewal', args: renewArgs },
} as const;
export type Tool = keyof typeof tools;
export type Arguments<T extends Tool> = z.output<(typeof tools)[T]['args']>;
export type Call = { [T in Tool]: { tool: T; args: Arguments<T> } }[Tool];

export function action(tool: string, args: unknown): Call {
  if (!Object.hasOwn(tools, tool)) throw new ApiError(400, 'PLUGIN_TOOL', 'This plugin tool is unavailable.');
  const parsed = tools[tool as Tool].args.safeParse(args);
  if (!parsed.success) throw new ApiError(400, 'PLUGIN_ARGUMENTS', parsed.error.issues[0].message);
  return { tool, args: parsed.data } as Call;
}

export const itemView = z.strictObject({
  id: z.uuid(), version: z.union([z.uuid(), z.hash('sha256')]), name: z.string().min(1).max(240), category: z.string().min(1).max(240),
  expiryType: expiryType.nullable(), effectiveExpiryDate: date.nullable(),
  event: z.strictObject({ date: date.nullable(), startsAt: z.iso.datetime({ offset: true }).nullable(), timezone: z.string().max(100),
    allDay: z.boolean(), status: z.enum(['UPCOMING', 'ONGOING', 'ENDED']) }).optional(),
  renewalMode: renewalMode.nullable(), canRenew: z.boolean(),
});
export const resultView = z.strictObject({
  items: z.array(itemView).max(20), total: z.number().int().min(0).max(80), hasMore: z.boolean(),
  from: date.optional(), to: date.optional(),
});
export type Result = z.output<typeof resultView>;

export type Connection = { id: string; user_id: string; plugin_id: string; external_identity: string;
  mode: 'mock' | 'live'; state: 'active' | 'revoked'; expires_at: Date; verified_at: Date; revoked_at: Date | null;
  credential_ciphertext?: string | null; refresh_fence?: string | null; refresh_until?: Date | null; relink_at?: Date | null };
export type Origin = 'assistant' | 'manual' | 'briefing';
export type Outcome = 'pending' | 'running' | 'succeeded' | 'failed' | 'denied' | 'cancelled' | 'expired' | 'ambiguous';
export type Execution = {
  id: string; user_id: string; connection_id: string; request_id: string; conversation_id: string | null; reply_id: string | null;
  tool: Tool; scope: Scope; origin: Origin; state: Outcome; mutation: boolean; sealed_arguments: string | null;
  sealed_result: string | null; fingerprint: string; lease_token: string | null; lease_until: Date | null;
  confirm_until: Date | null; finished_at: Date | null; expires_at: Date; created_at: Date; updated_at: Date; code: string | null;
};
export interface PluginAdapter {
  readonly slug: string;
  readonly mode: 'mock' | 'unavailable';
  execute(db: Knex.Transaction, connection: Connection, call: Call, zone: string, now: Date, signal: AbortSignal): Promise<unknown>;
}
