import { argon2, randomBytes, timingSafeEqual } from 'node:crypto';

function derive(password: string, salt: Buffer) {
  return new Promise<Buffer>((resolve, reject) => {
    argon2('argon2id', {
      message: Buffer.from(password), nonce: salt, parallelism: 1, memory: 19456, passes: 2, tagLength: 32,
    }, (error, key) => error ? reject(error) : resolve(key));
  });
}

export async function hashPassword(password: string) {
  const salt = randomBytes(16);
  const hash = await derive(password, salt);
  return `argon2id-v1$${salt.toString('base64url')}$${hash.toString('base64url')}`;
}

export async function verifyPassword(password: string, value: string) {
  const [version, saltText, hashText] = value.split('$');
  if (version !== 'argon2id-v1' || !saltText || !hashText) return false;
  const salt = Buffer.from(saltText, 'base64url');
  const hash = Buffer.from(hashText, 'base64url');
  if (salt.length !== 16 || hash.length !== 32) return false;
  return timingSafeEqual(hash, await derive(password, salt));
}
