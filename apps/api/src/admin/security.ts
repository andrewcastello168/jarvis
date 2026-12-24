import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import type { Knex } from 'knex';
import { ApiError } from '../http.js';
import { verifyPassword } from '../password.js';

export const denied = () => new ApiError(403, 'FORBIDDEN', 'This action requires additional permissions.');
export const conflict = (message: string) => new ApiError(409, 'CONFLICT', message);
export async function audit(tx: Knex, actor: string, action: string, target: string, detail: object = {}) {
  await tx('jarvis_admin_audit').insert({ actor_id: actor, action, target, detail });
}

// Only the deployment CLI calls this function. No public bootstrap endpoint or first-registration privilege.
export async function provisionOwner(db: Knex, id: string, email: string, password: string) {
  return db.transaction(async (tx) => {
    const state = await tx('jarvis_system').forUpdate().first('owner_id');
    if (!state || state.owner_id) throw conflict('Owner already provisioned.');
    const user = await tx('jarvis_users')
      .where({ id, email: email.toLowerCase(), status: 'active', role: 'user' })
      .forUpdate()
      .first('password_hash');
    if (!user || !(await verifyPassword(password, user.password_hash))) throw denied();
    await tx('jarvis_system').update({ owner_id: id });
    await tx('jarvis_users').where({ id }).update({ role: 'owner' });
    await tx('jarvis_sessions').where({ user_id: id }).whereNull('revoked_at').update({ revoked_at: new Date() });
    await audit(tx, id, 'owner.provisioned', id);
  });
}

export function seal(key: Buffer | undefined, context: string, value: string) {
  if (!key) throw conflict('Configure the server credential encryption key first.');
  const nonce = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, nonce);
  cipher.setAAD(Buffer.from(context));
  const payload = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
  return Buffer.concat([nonce, cipher.getAuthTag(), payload]).toString('base64');
}

export function unseal(key: Buffer | undefined, context: string, value: string) {
  if (!key) throw denied();
  const payload = Buffer.from(value, 'base64');
  const cipher = createDecipheriv('aes-256-gcm', key, payload.subarray(0, 12));
  cipher.setAAD(Buffer.from(context));
  cipher.setAuthTag(payload.subarray(12, 28));
  return Buffer.concat([cipher.update(payload.subarray(28)), cipher.final()]).toString('utf8');
}
