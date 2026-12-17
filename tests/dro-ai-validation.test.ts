import test from 'node:test';
import assert from 'node:assert/strict';
import { validateProviderBaseUrl, validateProviderModel, validateProviderLimits } from '../lib/dro-ai-validation';

test('accepts a clean HTTPS provider base URL', () => {
  assert.equal(validateProviderBaseUrl('https://api.openai.com/v1/'), 'https://api.openai.com/v1');
});

test('rejects insecure, credential-bearing, local, IP and unusual-port provider URLs', () => {
  for (const value of ['http://api.example.com/v1', 'https://user:pass@example.com/v1', 'https://localhost/v1', 'https://127.0.0.1/v1', 'https://10.0.0.2/v1', 'https://api.example.com:8443/v1', 'https://metadata.google.internal/v1']) {
    assert.throws(() => validateProviderBaseUrl(value), /must be a clean HTTPS URL|Private, local, IP-literal/);
  }
});

test('accepts normal model identifiers and rejects malformed values', () => {
  assert.equal(validateProviderModel('vendor/model-v2', 'fallback'), 'vendor/model-v2');
  assert.throws(() => validateProviderModel('model name with spaces', 'fallback'));
  assert.throws(() => validateProviderModel('x'.repeat(121), 'fallback'));
});

test('bounds generation temperature and response token limit', () => {
  assert.deepEqual(validateProviderLimits(0.7, 2048), { temperature: 0.7, maxTokens: 2048 });
  assert.throws(() => validateProviderLimits(-0.1, 2048));
  assert.throws(() => validateProviderLimits(2, 2048));
  assert.throws(() => validateProviderLimits(0.2, 64));
  assert.throws(() => validateProviderLimits(0.2, 9000));
});
