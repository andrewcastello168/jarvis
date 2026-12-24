import { z } from 'zod';
import type { issuerRequest } from '../discovery/http.js';
import { ApiError } from '../http.js';
import { itemView, type Call } from './contracts.js';

export const label = z
  .string()
  .max(240)
  .transform((value) =>
    value
      .replace(/[\p{Cc}\p{Cf}<>]/gu, ' ')
      .trim()
      .slice(0, 100),
  );
const receipt = z.object({ id: z.uuid(), version: z.string().regex(/^[a-f0-9]{64}$/) });
const base = receipt.extend({ name: label, category: label.nullable() });
const expiration = base.extend({
  itemKind: z.literal('EXPIRATION').optional(),
  expiryType: z.enum(['ONCE', 'NEVER', 'RECURRING']),
  effectiveExpiryDate: z.iso.date().nullable(),
  renewalMode: z.enum(['MANUAL', 'AUTOMATIC']).nullable(),
  canRenew: z.boolean(),
});
const occurrence = z.object({ startDate: z.iso.date(), endDate: z.iso.date() });
const timed = base.extend({
  itemKind: z.literal('EVENT'),
  repeatMode: z.enum(['ONCE', 'RECURRING']),
  currentOccurrences: z.array(occurrence),
  nextOccurrence: occurrence.nullable(),
  event: z.object({
    startDate: z.iso.date(),
    startTime: z.string().nullable(),
    allDay: z.boolean(),
    timezone: z.string(),
    durationSeconds: z.number().nullable(),
    durationDays: z.number().nullable(),
    foldPolicy: z.enum(['EARLIER', 'LATER']),
    reminderTime: z.string().nullable(),
    location: z.string().nullable(),
    meetingUrl: z.string().nullable(),
  }),
});

// Project an allowlist. Never send notes, private links or notification text to the model.
export const liveItem = z.union([expiration, timed]).transform((row) => {
  const common = { id: row.id, version: row.version, name: row.name, category: row.category || 'Lapse' };
  if (row.itemKind !== 'EVENT')
    return itemView.parse({
      ...common,
      expiryType: row.expiryType,
      effectiveExpiryDate: row.effectiveExpiryDate,
      renewalMode: row.renewalMode,
      canRenew: row.canRenew,
    });
  const e = row.event;
  const occurrence = row.currentOccurrences[0] ?? row.nextOccurrence;
  return itemView.parse({
    ...common,
    expiryType: row.repeatMode,
    renewalMode: null,
    canRenew: false,
    effectiveExpiryDate: occurrence?.startDate ?? (row.repeatMode === 'ONCE' ? e.startDate : null),
    reschedulable: row.repeatMode === 'ONCE' && e.durationSeconds == null && (e.durationDays ?? 1) === 1,
    event: { startDate: e.startDate, startTime: e.startTime ?? undefined, allDay: e.allDay, timezone: e.timezone },
  });
});

type Write = NonNullable<Parameters<typeof issuerRequest>[6]>;
type Send = (suffix: string, write?: Write) => ReturnType<typeof issuerRequest>;
const conflict = () => new ApiError(409, 'PLUGIN_CONFLICT', 'Refresh the item in Lapse before changing it.');
const invalid = () => new ApiError(422, 'PLUGIN_ARGUMENTS', 'Check the category, date and permissions in Lapse.');
export async function mutate(call: Call, key: string, send: Send) {
  const { tool, args } = call;
  const path = 'itemId' in args ? '/' + args.itemId : '';
  let suffix = path;
  let request: Write;
  if (tool === 'lapse.events.create') {
    request = { method: 'POST', key, body: { ...args, itemKind: 'EVENT', repeatMode: 'ONCE' } };
  } else if (tool === 'lapse.items.create') {
    if (!args.itemName || !args.mcId) throw invalid();
    request = { method: 'POST', key, body: { ...args, itemKind: 'EXPIRATION' } };
  } else {
    if (!('version' in args) || !args.version || !args.expectedName) throw invalid();
    const version = args.version;
    const before = await send(path);
    if (before.status !== 200 || before.etag !== '"' + version + '"') throw conflict();
    const item = liveItem.parse(before.data);
    if (item.id !== args.itemId || item.version !== version || item.name !== args.expectedName) throw conflict();
    if (tool === 'lapse.items.delete') request = { method: 'DELETE', key, version };
    else if (tool === 'lapse.items.renew') {
      if (item.event || !item.canRenew || item.effectiveExpiryDate !== args.expected_expiry_date) throw conflict();
      suffix += '/renew';
      request = {
        method: 'POST',
        key,
        version,
        body: { expected_expiry_date: args.expected_expiry_date, new_expiry_date: args.new_expiry_date },
      };
    } else if (tool === 'lapse.items.update') {
      const body: Record<string, unknown> = { itemName: args.itemName, mcId: args.mcId };
      if (args.event) {
        if (
          !item.reschedulable ||
          args.event.allDay !== item.event?.allDay ||
          args.event.timezone !== item.event.timezone
        )
          throw invalid();
        const { location, meetingUrl, reminderTime, foldPolicy } = timed.parse(before.data).event;
        body.event = {
          ...args.event,
          foldPolicy,
          location: location ?? undefined,
          meetingUrl: meetingUrl ?? undefined,
          reminderTime: reminderTime ?? undefined,
        };
      }
      request = { method: 'PATCH', key, version, body };
    } else throw invalid();
  }
  const response = await send(suffix, request);
  if ([400, 403, 422].includes(response.status)) throw invalid();
  if ([404, 409, 412, 428].includes(response.status)) throw conflict();
  // Beyond this point the change might have committed. Never retry or claim success on a malformed receipt.
  if (request.method === 'DELETE') {
    if (response.status !== 204 || (await send(path)).status !== 404) throw new Error('Delete not verified');
    return { deleted: true, items: [], total: 0, hasMore: false };
  }
  const accepted = receipt.parse(response.data);
  const etag = '"' + accepted.version + '"';
  if (response.status !== (path ? 200 : 201) || response.etag !== etag || (path && path !== '/' + accepted.id))
    throw new Error('Unexpected receipt');
  const after = await send('/' + accepted.id);
  const item = liveItem.parse(after.data);
  if (
    after.status !== 200 ||
    after.etag !== etag ||
    item.id !== accepted.id ||
    item.version !== accepted.version ||
    ('itemName' in args && args.itemName && item.name !== args.itemName) ||
    ('mcId' in args &&
      args.mcId &&
      z.object({ categoryId: z.number() }).parse(after.data).categoryId !== args.mcId) ||
    ('event' in args &&
      args.event &&
      (item.event?.startDate !== args.event.startDate ||
        item.event.startTime !== args.event.startTime ||
        item.event.timezone !== args.event.timezone ||
        item.event.allDay !== args.event.allDay)) ||
    (tool === 'lapse.items.create' &&
      (item.event ||
        item.expiryType !== args.expiryType ||
        (args.expiryType === 'ONCE' && args.expiryDate !== item.effectiveExpiryDate))) ||
    (tool === 'lapse.items.renew' && args.new_expiry_date !== item.effectiveExpiryDate)
  )
    throw new Error('Change not verified');
  return { items: [item], total: 1, hasMore: false };
}
