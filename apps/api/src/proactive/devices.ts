import { createCipheriv, createDecipheriv, createHmac, randomBytes } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import type { Knex } from 'knex';
import { z } from 'zod';
import { CONFIG, DB, type Config } from '../config.js';
import { ApiError, type AuthenticatedRequest } from '../http.js';
import { activeFamily, settings, type Device } from './types.js';

export const deviceInput = z.strictObject({
  installationId: z.uuid(), platform: z.enum(['ios', 'android']), permission: z.enum(['granted', 'denied', 'undetermined']),
  token: z.string().regex(/^Expo(?:nent)?PushToken\[[a-zA-Z0-9._~+/-]{8,128}\]$/).optional(),
}).refine(value => value.permission === 'granted' ? !!value.token : !value.token, { message: 'A granted device must supply a valid push token.' });
type Identity = AuthenticatedRequest['identity'];
export const revokeFields = (now: Date) => ({ revoked_at: now, token_ciphertext: null, token_digest: null, updated_at: now });

export function tokenDigest(key: Buffer, token: string) {
  return createHmac('sha256', key).update('jarvis-push-token:' + token).digest('hex');
}
export function sealToken(key: Buffer, token: string, owner: string, installation: string) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(Buffer.from(owner + ':' + installation));
  const ciphertext = Buffer.concat([cipher.update(token, 'utf8'), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), ciphertext]).toString('base64url');
}
export function openToken(key: Buffer, device: Device) {
  const payload = Buffer.from(device.token_ciphertext!, 'base64url');
  const cipher = createDecipheriv('aes-256-gcm', key, payload.subarray(0, 12));
  cipher.setAuthTag(payload.subarray(12, 28));
  cipher.setAAD(Buffer.from(device.user_id + ':' + device.installation_id));
  return Buffer.concat([cipher.update(payload.subarray(28)), cipher.final()]).toString('utf8');
}

@Injectable()
export class DeviceService {
  constructor(@Inject(DB) private readonly db: Knex, @Inject(CONFIG) private readonly config: Config) {}

  async register(identity: Identity, input: z.output<typeof deviceInput>) {
    const { userId, familyId } = identity;
    const key = this.config.proactive.pushKey;
    const now = new Date();
    return this.db.transaction(async tx => {
      await tx('jarvis_users').where({ id: userId, status: 'active' }).forUpdate().first('id');
      if (!await activeFamily(tx, now).where({ 's.user_id': userId, 's.family_id': familyId }).first('s.id')) {
        throw new ApiError(401, 'SESSION_INVALID', 'Sign in again to register this device.');
      }
      const mine = tx<Device>('jarvis_devices').where({ user_id: userId, installation_id: input.installationId }).whereNull('revoked_at');
      if (input.permission !== 'granted') {
        await mine.update({ ...revokeFields(now), permission: input.permission });
        return { state: input.permission };
      }
      if (this.config.proactive.pushMode === 'disabled' || !key) throw new ApiError(503, 'PUSH_DISABLED', 'Push delivery is unavailable.');
      if (!(await settings(tx, userId, true))?.prefs.push) throw new ApiError(409, 'PUSH_NOT_ENABLED', 'Enable push notifications in Settings.');
      await tx.raw('select pg_advisory_xact_lock(4849158, 85)');
      const digest = tokenDigest(key, input.token!);
      const ciphertext = sealToken(key, input.token!, userId, input.installationId);
      const previous = await mine.clone().forUpdate().first();
      await tx<Device>('jarvis_devices').whereNull('revoked_at').where(q => q.where({ installation_id: input.installationId }).orWhere({ token_digest: digest }))
        .modify(q => { if (previous) q.whereNot({ id: previous.id }); }).update(revokeFields(now));
      if (previous) {
        const revision = previous.token_digest !== digest || previous.family_id !== familyId ? tx.raw('gen_random_uuid()') : previous.revision;
        await mine.update({ token_digest: digest, token_ciphertext: ciphertext, family_id: familyId, revision,
          platform: input.platform, last_seen_at: now, updated_at: now });
      } else {
        await tx('jarvis_devices').insert({ user_id: userId, family_id: familyId, installation_id: input.installationId,
          platform: input.platform, permission: 'granted', token_ciphertext: ciphertext, token_digest: digest, last_seen_at: now });
      }
      const overflow = await tx('jarvis_devices').where({ user_id: userId }).whereNull('revoked_at')
        .orderBy('last_seen_at', 'desc').orderBy('id').offset(5).pluck('id');
      if (overflow.length) await tx('jarvis_devices').whereIn('id', overflow).update(revokeFields(now));
      return { state: 'registered' };
    });
  }

  async revoke(identity: Identity, installation: string) {
    await this.db('jarvis_devices').where({ user_id: identity.userId, family_id: identity.familyId, installation_id: installation })
      .whereNull('revoked_at').update(revokeFields(new Date()));
  }
}
