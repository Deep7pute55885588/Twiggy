import { describe, expect, it } from 'vitest';
import { hashBearerToken, hashPassword, newBearerToken, verifyPassword } from './security.js';

describe('credential helpers', () => {
  it('produces unguessable bearer tokens and stores only deterministic keyed hashes', () => {
    const first = newBearerToken();
    const second = newBearerToken();
    const secret = 'a'.repeat(32);

    expect(first).not.toBe(second);
    expect(hashBearerToken(first, secret)).toBe(hashBearerToken(first, secret));
    expect(hashBearerToken(first, secret)).not.toBe(hashBearerToken(first, 'b'.repeat(32)));
    expect(() => hashBearerToken(first, 'short')).toThrow('TOKEN_HASH_SECRET');
  });

  it('verifies password hashes without storing the password', async () => {
    const storedHash = await hashPassword('a long test-only password');

    expect(storedHash).not.toContain('a long test-only password');
    await expect(verifyPassword('a long test-only password', storedHash)).resolves.toBe(true);
    await expect(verifyPassword('wrong password', storedHash)).resolves.toBe(false);
  });
});
