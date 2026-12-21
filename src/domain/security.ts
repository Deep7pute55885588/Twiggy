import { createHmac, randomBytes, scrypt as nodeScrypt, timingSafeEqual } from 'node:crypto';

const TOKEN_BYTES = 32;
const PASSWORD_KEY_LENGTH = 64;

export function newBearerToken(): string {
  return randomBytes(TOKEN_BYTES).toString('base64url');
}

export function hashBearerToken(token: string, secret: string): string {
  if (secret.length < 32) {
    throw new Error('TOKEN_HASH_SECRET must contain at least 32 characters');
  }
  return createHmac('sha256', secret).update(token).digest('hex');
}

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const key = await derivePasswordKey(password, salt);
  return `scrypt$${salt.toString('hex')}$${key.toString('hex')}`;
}

export async function verifyPassword(password: string, storedHash: string): Promise<boolean> {
  const [algorithm, saltHex, keyHex] = storedHash.split('$');
  if (algorithm !== 'scrypt' || !saltHex || !keyHex || !/^[0-9a-f]{32}$/i.test(saltHex)) {
    return false;
  }

  const expected = Buffer.from(keyHex, 'hex');
  if (expected.length !== PASSWORD_KEY_LENGTH) {
    return false;
  }

  const actual = await derivePasswordKey(password, Buffer.from(saltHex, 'hex'));
  return timingSafeEqual(actual, expected);
}

function derivePasswordKey(password: string, salt: Buffer): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    nodeScrypt(password, salt, PASSWORD_KEY_LENGTH, (error, derivedKey) => {
      if (error) {
        reject(error);
        return;
      }
      resolve(derivedKey);
    });
  });
}
