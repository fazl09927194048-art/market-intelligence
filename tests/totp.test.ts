import test from 'node:test';
import assert from 'node:assert/strict';
import { createTotpSecret, decryptTotpSecret, encryptTotpSecret, verifyTotp, createRecoveryCodes, hashRecoveryCode, matchTotpStep } from '../lib/totp';

test('verifies RFC 6238 SHA-1 test vector at the 59 second timestamp', () => {
  const secret = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';
  assert.equal(verifyTotp(secret, '287082', 59_000), true);
  assert.equal(matchTotpStep(secret, '287082', 59_000), 1);
  assert.equal(verifyTotp(secret, '287083', 59_000), false);
  assert.equal(verifyTotp(secret, '12x082', 59_000), false);
});

test('generates a 160-bit base32 TOTP secret', () => {
  const secret = createTotpSecret();
  assert.match(secret, /^[A-Z2-7]{32}$/);
});

test('encrypts TOTP secrets with authenticated AES-256-GCM and rejects tampering', () => {
  process.env.AUTH_ENCRYPTION_KEY = Buffer.alloc(32, 7).toString('base64');
  const encrypted = encryptTotpSecret('TESTSECRET');
  assert.equal(decryptTotpSecret(encrypted), 'TESTSECRET');
  const [iv, tag, ciphertext] = encrypted.split('.');
  const damaged = [iv, tag, ciphertext.slice(0, -2) + 'AA'].join('.');
  assert.throws(() => decryptTotpSecret(damaged));
});

test('creates unique recovery codes and hashes them independent of separators and case', () => {
  process.env.AUTH_SECRET = 'test-only-auth-secret';
  const codes = createRecoveryCodes(10);
  assert.equal(new Set(codes).size, 10);
  assert.match(codes[0], /^[A-F0-9]{4}(-[A-F0-9]{4}){3}$/);
  assert.equal(hashRecoveryCode(codes[0]), hashRecoveryCode(codes[0].toLowerCase().replace(/-/g, '')));
});
