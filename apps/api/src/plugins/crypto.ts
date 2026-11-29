import { createCipheriv, createDecipheriv, createHmac, randomBytes } from 'node:crypto';

export function seal(key: Buffer, binding: string, data: unknown) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(Buffer.from(binding));
  return Buffer.concat([iv, cipher.update(JSON.stringify(data)), cipher.final(), cipher.getAuthTag()]).toString('base64url');
}
export function open(key: Buffer, binding: string, ciphertext: string): unknown {
  if (ciphertext.length > 32768) throw new Error('Plugin payload exceeds limit');
  const raw = Buffer.from(ciphertext, 'base64url');
  const decipher = createDecipheriv('aes-256-gcm', key, raw.subarray(0, 12));
  decipher.setAAD(Buffer.from(binding));
  decipher.setAuthTag(raw.subarray(-16));
  return JSON.parse(Buffer.concat([decipher.update(raw.subarray(12, -16)), decipher.final()]).toString('utf8'));
}
export function fingerprint(key: Buffer, input: unknown) {
  return createHmac('sha256', key).update('jarvis-plugin-intent:').update(JSON.stringify(input)).digest('hex');
}
