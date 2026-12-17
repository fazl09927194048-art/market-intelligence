import {
  createCipheriv,
  createDecipheriv,
  createHmac,
  randomBytes,
  timingSafeEqual
} from 'crypto';

const BASE32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const STEP_SECONDS = 30;
const DIGITS = 6;
const WINDOW = 1;

function encryptionKey(): Buffer {
  const encoded = process.env.AUTH_ENCRYPTION_KEY;
  if (!encoded) throw new Error('AUTH_ENCRYPTION_KEY is not configured');
  const key = Buffer.from(encoded, 'base64');
  if (key.length !== 32) throw new Error('AUTH_ENCRYPTION_KEY must be a base64-encoded 32-byte key');
  return key;
}

function base32Encode(input: Buffer): string {
  let bits = 0;
  let value = 0;
  let output = '';
  for (const byte of input) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      output += BASE32[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) output += BASE32[(value << (5 - bits)) & 31];
  return output;
}

function base32Decode(input: string): Buffer {
  let bits = 0;
  let value = 0;
  const bytes: number[] = [];
  for (const char of input.replace(/=+$/g, '').toUpperCase()) {
    const index = BASE32.indexOf(char);
    if (index < 0) throw new Error('Invalid TOTP secret');
    value = (value << 5) | index;
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Buffer.from(bytes);
}

export function createTotpSecret(): string {
  return base32Encode(randomBytes(20));
}

export function encryptTotpSecret(secret: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', encryptionKey(), iv);
  const ciphertext = Buffer.concat([cipher.update(secret, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return [iv, tag, ciphertext].map(part => part.toString('base64url')).join('.');
}

export function decryptTotpSecret(encrypted: string): string {
  const [ivText, tagText, ciphertextText, extra] = encrypted.split('.');
  if (!ivText || !tagText || !ciphertextText || extra) throw new Error('Invalid encrypted TOTP secret');
  const decipher = createDecipheriv('aes-256-gcm', encryptionKey(), Buffer.from(ivText, 'base64url'));
  decipher.setAuthTag(Buffer.from(tagText, 'base64url'));
  return Buffer.concat([
    decipher.update(Buffer.from(ciphertextText, 'base64url')),
    decipher.final()
  ]).toString('utf8');
}

function totpAt(secret: string, timestampMs: number): string {
  const counter = Math.floor(timestampMs / 1000 / STEP_SECONDS);
  const message = Buffer.alloc(8);
  message.writeBigUInt64BE(BigInt(counter));
  const digest = createHmac('sha1', base32Decode(secret)).update(message).digest();
  const offset = digest[digest.length - 1] & 15;
  const binary = ((digest[offset] & 127) << 24) |
    ((digest[offset + 1] & 255) << 16) |
    ((digest[offset + 2] & 255) << 8) |
    (digest[offset + 3] & 255);
  return String(binary % (10 ** DIGITS)).padStart(DIGITS, '0');
}

export function matchTotpStep(secret: string, code: string, now = Date.now()): number | null {
  if (!/^\d{6}$/.test(code)) return null;
  const candidate = Buffer.from(code);
  const currentStep = Math.floor(now / 1000 / STEP_SECONDS);
  for (let offset = -WINDOW; offset <= WINDOW; offset += 1) {
    const step = currentStep + offset;
    const message = Buffer.alloc(8);
    message.writeBigUInt64BE(BigInt(step));
    const digest = createHmac('sha1', base32Decode(secret)).update(message).digest();
    const dynamicOffset = digest[digest.length - 1] & 15;
    const binary = ((digest[dynamicOffset] & 127) << 24) |
      ((digest[dynamicOffset + 1] & 255) << 16) |
      ((digest[dynamicOffset + 2] & 255) << 8) |
      (digest[dynamicOffset + 3] & 255);
    const expected = Buffer.from(String(binary % (10 ** DIGITS)).padStart(DIGITS, '0'));
    if (candidate.length === expected.length && timingSafeEqual(candidate, expected)) return step;
  }
  return null;
}

export function verifyTotp(secret: string, code: string, now = Date.now()): boolean {
  return matchTotpStep(secret, code, now) !== null;
}

function recoveryPepper(): string {
  const secret = process.env.AUTH_SECRET;
  if (!secret) throw new Error('AUTH_SECRET is not configured');
  return secret;
}

export function createRecoveryCodes(count = 10): string[] {
  return Array.from({ length: count }, () =>
    randomBytes(8).toString('hex').toUpperCase().match(/.{1,4}/g)!.join('-')
  );
}

export function hashRecoveryCode(code: string): string {
  const normalized = code.replace(/-/g, '').toUpperCase();
  return createHmac('sha256', recoveryPepper()).update('dro-recovery-v1\\0').update(normalized).digest('hex');
}
