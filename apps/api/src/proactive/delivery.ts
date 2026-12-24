import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import type { Knex } from 'knex';
import { CONFIG, DB, type Config } from '../config.js';
import { completedFeed, insightView } from './candidates.js';
import { openToken, revokeFields } from './devices.js';
import { DisabledDelivery, ExpoDelivery, MockDelivery, type DeliveryError, type NotificationDeliveryProvider, type Receipt } from './providers.js';
import { localTime, quietUntil } from './time.js';
import { activeFamily, day, eventEnabled, hour, settings, type Device, type Event } from './types.js';

export const DELIVERY_PROVIDER_OVERRIDE = Symbol('DELIVERY_PROVIDER_OVERRIDE');
type Attempt = {
  id: string; user_id: string; notification_id: string; device_id: string; device_revision: string;
  provider: 'expo' | 'mock'; state: 'queued' | 'sending' | 'submitted' | 'accepted' | 'failed' | 'cancelled' | 'ambiguous'; attempt: number;
  ticket_id: string | null; sent_at: Date | null; lease_token: string | null; lease_until: Date | null;
  next_at: Date; updated_at: Date; receipt_id: string | null; receipt_at: Date | null; error_code: string | null;
};
const minute = 60_000;

@Injectable()
export class PushDelivery {
  private readonly provider: NotificationDeliveryProvider;
  constructor(@Inject(DB) private readonly db: Knex, @Inject(CONFIG) private readonly config: Config,
    @Inject(DELIVERY_PROVIDER_OVERRIDE) override: NotificationDeliveryProvider | null) {
    const { pushMode, pushKey, expoAccessToken } = config.proactive;
    this.provider = override ?? (!pushKey || pushMode === 'disabled' ? new DisabledDelivery() :
      pushMode === 'mock' ? new MockDelivery() : new ExpoDelivery(expoAccessToken));
  }

  get mode() { return this.provider.mode; }

  private async claim(state: 'queued' | 'submitted', now: Date, limit: number) {
    return this.db.transaction(async tx => {
      const rows = await tx<Attempt>('jarvis_notification_history').where('provider', this.provider.mode).where({ state })
        .where('next_at', '<=', now).where(q => q.whereNull('lease_until').orWhere('lease_until', '<=', now))
        .orderBy('next_at').orderBy('id').limit(limit).forUpdate().skipLocked();
      const token = randomUUID();
      if (rows.length) await tx('jarvis_notification_history').whereIn('id', rows.map(row => row.id)).update({
        ...(state === 'queued' ? { state: 'sending' } : {}),
        lease_token: token, lease_until: new Date(+now + 30_000), updated_at: now,
      });
      return rows.map(row => ({ ...row, lease_token: token }));
    });
  }

  private async failed(tx: Knex.Transaction, attempt: Attempt, error: DeliveryError, now: Date, event?: Event) {
    const previous = tx('jarvis_notification_history').where({ id: attempt.id });
    if (error === 'DEVICE_NOT_REGISTERED') {
      await tx('jarvis_devices').where({ id: attempt.device_id, revision: attempt.device_revision }).whereNull('revoked_at').update(revokeFields(now));
    }
    const retry = error === 'RATE_LIMIT' && attempt.attempt < 3 && !!event && +event.expires_at > +now + 10 * minute;
    await previous.update({ state: 'failed', error_code: error, retryable: retry, lease_token: null, lease_until: null, updated_at: now });
    if (retry) await tx('jarvis_notification_history').insert({
      user_id: attempt.user_id, notification_id: attempt.notification_id, device_id: attempt.device_id, device_revision: attempt.device_revision,
      provider: attempt.provider, attempt: attempt.attempt + 1, next_at: new Date(+now + 2 ** attempt.attempt * minute), created_at: now, updated_at: now,
    }).onConflict(['notification_id', 'device_id', 'attempt']).ignore();
  }

  async process(signal: AbortSignal, time?: Date) {
    if (this.mode === 'disabled' || !this.config.proactive.pushKey || signal.aborted) return 0;
    const expiredAt = time ?? new Date();
    await this.db.transaction(async tx => {
      const expired = await tx('jarvis_notification_history').where({ state: 'sending' }).where('lease_until', '<=', expiredAt)
        .select('id').limit(50).forUpdate().skipLocked();
      await tx('jarvis_notification_history').whereIn('id', expired.map(row => row.id)).update({
        state: 'ambiguous', error_code: 'INTERRUPTED', lease_token: null, lease_until: null, updated_at: expiredAt,
      });
    });
    let count = 0;
    for (let i = 0; i < this.config.proactive.batch && !signal.aborted; i++) {
      const [attempt] = await this.claim('queued', time ?? new Date(), 1);
      if (!attempt) break;
      await this.send(attempt, signal, time);
      count++;
    }
    return count;
  }

  private send(attempt: Attempt, signal: AbortSignal, time?: Date) {
    return this.db.transaction(async tx => {
      // This lock order serializes a bounded outbound handoff with revocation, account switching and preference changes.
      const current = await settings(tx, attempt.user_id, true);
      const device = await tx<Device>('jarvis_devices').where({ id: attempt.device_id, user_id: attempt.user_id }).forUpdate().first();
      const now = time ?? new Date();
      const work = await tx<Attempt>('jarvis_notification_history').where({ id: attempt.id, state: 'sending', lease_token: attempt.lease_token })
        .where('lease_until', '>', now).forUpdate().first();
      if (!work) return;
      const update = (fields: Record<string, unknown>) => tx('jarvis_notification_history').where({ id: attempt.id }).update({
        ...fields, lease_token: null, lease_until: null, updated_at: time ?? new Date(),
      });
      const event = await tx<Event>('jarvis_notifications').where({ id: attempt.notification_id, user_id: attempt.user_id }).where('expires_at', '>', now).first();
      if (!current?.prefs.push || !device || device.revoked_at || device.revision !== attempt.device_revision || !event ||
        +device.last_seen_at < +now - 60 * day || !eventEnabled(event.kind, current,event.evidence) ||
        !await activeFamily(tx, now).where({ 's.user_id': attempt.user_id, 's.family_id': device.family_id }).first('s.id')) {
        await update({ state: 'cancelled', error_code: 'NO_ACTIVE_PERMISSION' });
        return;
      }
      const eventDay = localTime(event.created_at, current.zone).day;
      if (eventDay !== localTime(now, current.zone).day || +now - +event.created_at > 18 * hour ||
        (event.kind === 'insight' && (!event.evidence || !await insightView(tx, event.user_id, event.evidence))) ||
        (event.kind === 'radar' && !await completedFeed(tx, event.user_id, now).where('a.id', event.article_id)
          .where('f.score', '>=', this.config.proactive.threshold).whereRaw('coalesce(a.published_at,a.fetched_at) >= ?', [new Date(+now - day)]).first('a.id'))) {
        await update({ state: 'cancelled', error_code: 'UPDATE_NO_LONGER_ELIGIBLE' });
        return;
      }
      const quiet = quietUntil(now, current.zone, current.prefs.quietStart, current.prefs.quietEnd);
      if (quiet || signal.aborted) {
        await update({ state: 'queued', next_at: quiet ?? new Date(+now + minute) });
        return;
      }

      let token: string;
      try { token = openToken(this.config.proactive.pushKey!, device); }
      catch { await this.failed(tx, attempt, 'CREDENTIALS', now); return; }
      const preview = current.prefs.lockScreenPreview && event.kind === 'radar';
      const ticket = await this.provider.send({
        to: token, title: preview ? event.title : 'JARVIS', body: preview ? event.body : 'You have a new update.',
        notificationId: event.id, ttl: 900,
      }, attempt.id, AbortSignal.any([signal, AbortSignal.timeout(4500)])).catch(() => ({ state: 'ambiguous' as const }));
      const sent = time ?? new Date();
      if (ticket.state === 'submitted') await update({
        state: 'submitted', ticket_id: ticket.id, sent_at: sent, next_at: new Date(+sent + (this.mode === 'mock' ? 0 : 15 * minute)),
      });
      if (ticket.state === 'ambiguous') await update({ state: 'ambiguous', error_code: 'UNKNOWN_SUBMISSION', sent_at: sent });
      if (ticket.state === 'failed') {
        await update({ sent_at: sent });
        await this.failed(tx, attempt, ticket.error, sent, event);
      }
    });
  }

  async receipts(signal: AbortSignal, time?: Date) {
    if (this.mode === 'disabled' || signal.aborted) return 0;
    const now = time ?? new Date();
    const rows = await this.claim('submitted', now, this.config.proactive.batch * 5);
    const outstanding = rows.filter(row => row.ticket_id && row.sent_at && +now - +row.sent_at < day);
    const results = outstanding.length ? await this.provider.receipts(outstanding.map(row => row.ticket_id!),
      AbortSignal.any([signal, AbortSignal.timeout(4500)])).catch(() => new Map<string, Receipt>()) : new Map<string, Receipt>();
    for (const attempt of rows) {
      await this.db.transaction(async tx => {
        if (results.get(attempt.ticket_id!)?.state === 'failed') await tx('jarvis_devices').where({ id: attempt.device_id }).forUpdate().first('id');
        const selected = tx<Attempt>('jarvis_notification_history').where({ id: attempt.id, lease_token: attempt.lease_token, state: 'submitted' })
          .where('lease_until', '>', time ?? new Date());
        if (!await selected.clone().forUpdate().first('id')) return;
        const receipt = results.get(attempt.ticket_id!);
        const fields = { lease_token: null, lease_until: null, updated_at: now };
        if (receipt?.state === 'accepted') {
          await selected.update({ ...fields, state: 'accepted', receipt_id: attempt.ticket_id, receipt_at: now });
        } else if (receipt?.state === 'failed') {
          const event = await tx<Event>('jarvis_notifications').where({ id: attempt.notification_id, user_id: attempt.user_id }).first();
          await tx('jarvis_notification_history').where({ id: attempt.id }).update({ receipt_id: attempt.ticket_id, receipt_at: now });
          await this.failed(tx, attempt, receipt.error, now, event);
        } else if (!attempt.sent_at || +now - +attempt.sent_at >= day) {
          await selected.update({ ...fields, state: 'ambiguous', error_code: 'RECEIPT_UNAVAILABLE' });
        } else {
          await selected.update({ ...fields, next_at: new Date(+now + 15 * minute) });
        }
      });
    }
    return rows.length;
  }
}
