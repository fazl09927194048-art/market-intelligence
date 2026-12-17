import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, createHmac, randomUUID } from 'node:crypto';

function decodeBase32(input: string): Buffer {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  let bits = 0;
  let value = 0;
  const bytes: number[] = [];
  for (const char of input) {
    value = (value << 5) | alphabet.indexOf(char);
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Buffer.from(bytes);
}

function totpCode(secret: string, timestamp = Date.now()): string {
  const counter = BigInt(Math.floor(timestamp / 30_000));
  const message = Buffer.alloc(8);
  message.writeBigUInt64BE(counter);
  const digest = createHmac('sha1', decodeBase32(secret)).update(message).digest();
  const offset = digest[digest.length - 1] & 15;
  const binary = ((digest[offset] & 127) << 24) |
    ((digest[offset + 1] & 255) << 16) |
    ((digest[offset + 2] & 255) << 8) |
    (digest[offset + 3] & 255);
  return String(binary % 1_000_000).padStart(6, '0');
}

async function waitForNextTotpStep() {
  const delay = 30_000 - (Date.now() % 30_000) + 1_000;
  await new Promise(resolve => setTimeout(resolve, delay));
}

test('PostgreSQL auth flow enforces TOTP replay, recovery rotation, single-use and challenge limits', {
  skip: !process.env.TEST_DATABASE_URL
}, async () => {
  const databaseUrl = process.env.TEST_DATABASE_URL!;
  process.env.DATABASE_URL = databaseUrl;
  process.env.DATABASE_SSL = 'false';
  process.env.AUTH_SECRET = 'integration-test-secret-do-not-use-in-production';
  process.env.AUTH_ENCRYPTION_KEY = Buffer.alloc(32, 19).toString('base64');

  const [{ registerUser, startTwoFactorSetup, enableTwoFactor, loginUser, completeTwoFactorLogin, regenerateRecoveryCodes, getTwoFactorStatus, listUserSecurityEvents, getCurrentUser, changeUserPassword, rotateUserAccountToken, sessionCookie }, admin] =
    await Promise.all([import('../lib/auth'), import('pg').then(module => new module.Pool({ connectionString: databaseUrl }))]);

  let userId: string | undefined;
  try {
    const registered = await registerUser({
      name: 'DRO integration ' + randomUUID(),
      password: 'integration-password-2026'
    });
    userId = registered.user.id;
    assert.match(registered.accountToken, /^\d{250}$/);

    const setup = await startTwoFactorSetup(userId);
    assert.match(setup.otpauthUri, /^otpauth:\/\/totp\//);
    const enrollmentCodes = await enableTwoFactor(userId, totpCode(setup.secret));
    assert.equal(enrollmentCodes.length, 10);
    assert.equal((await getTwoFactorStatus(userId)).enabled, true);
    assert.equal((await getTwoFactorStatus(userId)).recoveryCodesRemaining, 10);

    // Enrollment consumes its TOTP time step; wait for a fresh one before login.
    await waitForNextTotpStep();
    const firstCode = totpCode(setup.secret);
    const firstLogin = await loginUser(registered.accountToken, 'integration-password-2026');
    assert.equal(firstLogin.challengeRequired, true);
    if (!firstLogin.challengeRequired) throw new Error('Expected a 2FA challenge');
    const authenticated = await completeTwoFactorLogin(firstLogin.challengeToken, firstCode, { userAgent: 'DRO integration test' });
    assert.ok(authenticated.token);
    assert.equal((await getTwoFactorStatus(userId)).enabled, true);
    assert.equal((await listUserSecurityEvents(userId)).length, 1);

    const replayLogin = await loginUser(registered.accountToken, 'integration-password-2026');
    if (!replayLogin.challengeRequired) throw new Error('Expected a second 2FA challenge');
    await assert.rejects(
      completeTwoFactorLogin(replayLogin.challengeToken, firstCode),
      /نادرست|نامعتبر/
    );

    await waitForNextTotpStep();
    const rotationCode = totpCode(setup.secret);
    const rotatedCodes = await regenerateRecoveryCodes(userId, 'integration-password-2026', rotationCode);
    assert.equal(rotatedCodes.length, 10);
    assert.equal((await getTwoFactorStatus(userId)).recoveryCodesRemaining, 10);

    const oldCodeLogin = await loginUser(registered.accountToken, 'integration-password-2026');
    if (!oldCodeLogin.challengeRequired) throw new Error('Expected a recovery challenge');
    await assert.rejects(completeTwoFactorLogin(oldCodeLogin.challengeToken, enrollmentCodes[0]), /نادرست|نامعتبر/);

    const recoveryLogin = await loginUser(registered.accountToken, 'integration-password-2026');
    if (!recoveryLogin.challengeRequired) throw new Error('Expected a fresh recovery challenge');
    const recovered = await completeTwoFactorLogin(recoveryLogin.challengeToken, rotatedCodes[0], { userAgent: 'DRO integration test' });
    assert.ok(recovered.token);
    assert.equal((await listUserSecurityEvents(userId)).length, 1);
    assert.equal((await getTwoFactorStatus(userId)).recoveryCodesRemaining, 9);

    const reusedRecoveryLogin = await loginUser(registered.accountToken, 'integration-password-2026');
    if (!reusedRecoveryLogin.challengeRequired) throw new Error('Expected a recovery replay challenge');
    await assert.rejects(completeTwoFactorLogin(reusedRecoveryLogin.challengeToken, rotatedCodes[0]), /نادرست|نامعتبر/);

    const limitedLogin = await loginUser(registered.accountToken, 'integration-password-2026');
    if (!limitedLogin.challengeRequired) throw new Error('Expected an attempt-limit challenge');
    for (let attempt = 0; attempt < 5; attempt += 1) {
      await assert.rejects(
        completeTwoFactorLogin(limitedLogin.challengeToken, 'NOT-A-RECOVERY-CODE'),
        /نادرست|نامعتبر/
      );
    }
    await assert.rejects(
      completeTwoFactorLogin(limitedLogin.challengeToken, 'NOT-A-RECOVERY-CODE'),
      /منقضی|معتبر نیست|نامعتبر/
    );

    const expiredLogin = await loginUser(registered.accountToken, 'integration-password-2026');
    if (!expiredLogin.challengeRequired) throw new Error('Expected an expiry challenge');
    const challengeHash = createHash('sha256').update(expiredLogin.challengeToken).digest('hex');
    await admin.query(
      'UPDATE auth_login_challenges SET expires_at=NOW()-INTERVAL \'1 second\' WHERE challenge_hash=$1',
      [challengeHash]
    );
    await assert.rejects(
      completeTwoFactorLogin(expiredLogin.challengeToken, rotatedCodes[1]),
      /منقضی|معتبر نیست|نامعتبر/
    );

    // Password changes must revoke both established sessions and pending 2FA challenges.
    const pendingBeforePasswordChange = await loginUser(registered.accountToken, 'integration-password-2026');
    if (!pendingBeforePasswordChange.challengeRequired) throw new Error('Expected a pending challenge before password change');
    await changeUserPassword(userId, 'integration-password-2026', 'integration-password-rotated-2026');
    const oldSessionCookie = sessionCookie(authenticated.token, authenticated.expires);
    assert.equal(await getCurrentUser(oldSessionCookie), null);
    await assert.rejects(
      completeTwoFactorLogin(pendingBeforePasswordChange.challengeToken, rotatedCodes[2]),
      /منقضی|معتبر نیست|نامعتبر/
    );
    await assert.rejects(
      loginUser(registered.accountToken, 'integration-password-2026'),
      /نادرست/
    );

    // Rotating the 250-digit account token revokes sessions and outstanding challenges too.
    const newPasswordLogin = await loginUser(registered.accountToken, 'integration-password-rotated-2026');
    if (!newPasswordLogin.challengeRequired) throw new Error('Expected a 2FA challenge after password change');
    const postPasswordSession = await completeTwoFactorLogin(newPasswordLogin.challengeToken, rotatedCodes[3]);
    const postPasswordCookie = sessionCookie(postPasswordSession.token, postPasswordSession.expires);
    const pendingBeforeTokenRotation = await loginUser(registered.accountToken, 'integration-password-rotated-2026');
    if (!pendingBeforeTokenRotation.challengeRequired) throw new Error('Expected a pending challenge before token rotation');
    const newAccountToken = await rotateUserAccountToken(userId, 'integration-password-rotated-2026');
    assert.match(newAccountToken, /^\d{250}$/);
    assert.equal(await getCurrentUser(postPasswordCookie), null);
    await assert.rejects(
      completeTwoFactorLogin(pendingBeforeTokenRotation.challengeToken, rotatedCodes[4]),
      /منقضی|معتبر نیست|نامعتبر/
    );
    await assert.rejects(
      loginUser(registered.accountToken, 'integration-password-rotated-2026'),
      /نادرست/
    );
    const rotatedTokenLogin = await loginUser(newAccountToken, 'integration-password-rotated-2026');
    assert.equal(rotatedTokenLogin.challengeRequired, true);
  } finally {
    if (userId) await admin.query('DELETE FROM users WHERE id=$1', [userId]);
    await admin.end();
  }
});
