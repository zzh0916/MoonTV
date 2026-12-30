/** @jest-environment node */

import { webcrypto } from 'crypto';

if (!globalThis.crypto || !globalThis.crypto.subtle) {
  Object.defineProperty(globalThis, 'crypto', {
    value: webcrypto,
    configurable: true,
  });
}

import {
  buildAuthSignaturePayload,
  hashPassword,
  signHmacSha256,
  timingSafeEqualBytes,
  timingSafeEqualStrings,
  verifyHmacSha256,
  verifyPassword,
} from '@/lib/crypto';

describe('crypto helpers', () => {
  test('timingSafeEqualBytes compares accurately', () => {
    expect(
      timingSafeEqualBytes(new Uint8Array([1, 2, 3]), new Uint8Array([1, 2, 3]))
    ).toBe(true);
    expect(
      timingSafeEqualBytes(new Uint8Array([1, 2, 3]), new Uint8Array([1, 2, 4]))
    ).toBe(false);
    expect(
      timingSafeEqualBytes(new Uint8Array([1, 2]), new Uint8Array([1, 2, 3]))
    ).toBe(false);
  });

  test('timingSafeEqualStrings compares accurately', () => {
    expect(timingSafeEqualStrings('secret-token', 'secret-token')).toBe(true);
    expect(timingSafeEqualStrings('secret-token', 'secret-tokeN')).toBe(false);
    expect(timingSafeEqualStrings('short', 'longer')).toBe(false);
  });

  test('hashPassword creates unique salted PBKDF2 hashes and verifyPassword validates them', async () => {
    const hash1 = await hashPassword('my-pass-123');
    const hash2 = await hashPassword('my-pass-123');

    expect(hash1.startsWith('pbkdf2_sha256$100000$')).toBe(true);
    expect(hash1).not.toEqual(hash2);

    const ok = await verifyPassword('my-pass-123', hash1);
    expect(ok).toEqual({ ok: true, needsRehash: false });

    const wrong = await verifyPassword('wrong-pass', hash1);
    expect(wrong).toEqual({ ok: false, needsRehash: false });
  });

  test('verifyPassword handles legacy plaintext passwords and flags rehash', async () => {
    const ok = await verifyPassword('legacy-pass', 'legacy-pass');
    expect(ok).toEqual({ ok: true, needsRehash: true });

    const wrong = await verifyPassword('other-pass', 'legacy-pass');
    expect(wrong).toEqual({ ok: false, needsRehash: false });
  });

  test('verifyPassword rejects empty or malformed stored values', async () => {
    expect(await verifyPassword('abc', '')).toEqual({
      ok: false,
      needsRehash: false,
    });
    expect(await verifyPassword('abc', 'pbkdf2_sha256$bad')).toEqual({
      ok: false,
      needsRehash: false,
    });
    expect(
      await verifyPassword('abc', 'pbkdf2_sha256$200000$aabb$ccdd')
    ).toEqual({ ok: false, needsRehash: false });
  });

  test('signHmacSha256 and verifyHmacSha256 validate payloads and reject tampering', async () => {
    const payload = buildAuthSignaturePayload({
      mode: 'db',
      username: 'alice',
      role: 'admin',
      timestamp: 1700000000000,
    });
    const secret = 'top-secret-key';
    const sig = await signHmacSha256(payload, secret);

    expect(await verifyHmacSha256(payload, sig, secret)).toBe(true);
    expect(await verifyHmacSha256(payload, sig, 'wrong-secret')).toBe(false);
    expect(await verifyHmacSha256(`${payload}!`, sig, secret)).toBe(false);
    expect(await verifyHmacSha256(payload, 'not-hex', secret)).toBe(false);
  });
});
