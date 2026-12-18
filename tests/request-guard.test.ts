import test from 'node:test';
import assert from 'node:assert/strict';
import { readBoundedJsonBody } from '../lib/request-guard';

test('reads valid JSON when Content-Length is absent', async () => {
  const request = new Request('https://example.test/api', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ symbol: 'BTCUSDT' }),
  });
  const result = await readBoundedJsonBody<{ symbol: string }>(request, 128);
  assert.equal(result.ok, true);
  if (result.ok) assert.equal(result.value.symbol, 'BTCUSDT');
});

test('rejects streamed request bodies that exceed the byte cap without Content-Length', async () => {
  const request = new Request('https://example.test/api', {
    method: 'POST',
    body: 'x'.repeat(256),
  });
  const result = await readBoundedJsonBody(request, 32);
  assert.equal(result.ok, false);
  if (!result.ok) assert.equal(result.status, 413);
});

test('rejects oversized declared Content-Length before reading the body', async () => {
  const request = new Request('https://example.test/api', {
    method: 'POST',
    headers: { 'content-length': '500' },
    body: '{}',
  });
  const result = await readBoundedJsonBody(request, 32);
  assert.equal(result.ok, false);
  if (!result.ok) assert.equal(result.status, 413);
});

test('rejects malformed JSON and missing bodies', async () => {
  const malformed = new Request('https://example.test/api', { method: 'POST', body: '{bad' });
  const malformedResult = await readBoundedJsonBody(malformed, 32);
  assert.equal(malformedResult.ok, false);
  if (!malformedResult.ok) assert.equal(malformedResult.status, 400);

  const missing = new Request('https://example.test/api', { method: 'POST' });
  const missingResult = await readBoundedJsonBody(missing, 32);
  assert.equal(missingResult.ok, false);
  if (!missingResult.ok) assert.equal(missingResult.status, 400);
});

import { consumeRateLimit, trustedClientIp } from '../lib/request-guard';

function withProxyTrust<T>(enabled: boolean, callback: () => T): T {
  const previous = process.env.TRUST_PROXY_HEADERS;
  if (enabled) process.env.TRUST_PROXY_HEADERS = 'true';
  else delete process.env.TRUST_PROXY_HEADERS;
  try { return callback(); }
  finally {
    if (previous === undefined) delete process.env.TRUST_PROXY_HEADERS;
    else process.env.TRUST_PROXY_HEADERS = previous;
  }
}

test('ignores spoofed forwarded IP headers unless trusted proxy mode is enabled', () => {
  withProxyTrust(false, () => {
    const scope = 'spoofed-forwarded-ip-regression';
    const first = new Request('https://example.test/api', { headers: { 'x-forwarded-for': '198.51.100.10' } });
    const spoofed = new Request('https://example.test/api', { headers: { 'x-forwarded-for': '203.0.113.20' } });
    assert.equal(consumeRateLimit(first, scope, 1).allowed, true);
    assert.equal(consumeRateLimit(spoofed, scope, 1).allowed, false);
  });
});

test('uses only validated Cloudflare client IP when trusted proxy mode is enabled', () => {
  withProxyTrust(true, () => {
    const scope = 'trusted-cloudflare-ip-regression';
    const first = new Request('https://example.test/api', {
      headers: { 'cf-connecting-ip': '198.51.100.10', 'x-forwarded-for': '203.0.113.20', 'x-real-ip': '203.0.113.30' },
    });
    const spoofedForwarded = new Request('https://example.test/api', {
      headers: { 'cf-connecting-ip': '198.51.100.10', 'x-forwarded-for': '192.0.2.99', 'x-real-ip': '192.0.2.98' },
    });
    const secondClient = new Request('https://example.test/api', {
      headers: { 'cf-connecting-ip': '198.51.100.11', 'x-forwarded-for': '203.0.113.20' },
    });
    assert.equal(trustedClientIp(first), '198.51.100.10');
    assert.equal(consumeRateLimit(first, scope, 1).allowed, true);
    assert.equal(consumeRateLimit(spoofedForwarded, scope, 1).allowed, false);
    assert.equal(consumeRateLimit(secondClient, scope, 1).allowed, true);
  });
});

test('falls back to a shared conservative bucket when the trusted IP header is missing or invalid', () => {
  withProxyTrust(true, () => {
    const scope = 'missing-cloudflare-ip-regression';
    const missing = new Request('https://example.test/api', { headers: { 'x-forwarded-for': '198.51.100.10' } });
    const invalid = new Request('https://example.test/api', { headers: { 'cf-connecting-ip': 'not-an-ip' } });
    assert.equal(trustedClientIp(missing), null);
    assert.equal(consumeRateLimit(missing, scope, 1).allowed, true);
    assert.equal(trustedClientIp(invalid), null);
    assert.equal(consumeRateLimit(invalid, scope, 1).allowed, false);
  });
});

test('keeps the in-memory rate-limit bucket map bounded under rotating client keys', () => {
  withProxyTrust(true, () => {
  const scope = 'bounded-eviction-regression';
  const first = new Request('https://example.test/api', { headers: { 'cf-connecting-ip': '198.51.100.1' } });
  assert.equal(consumeRateLimit(first, scope, 1).allowed, true);

  for (let index = 0; index < 5_000; index += 1) {
    const request = new Request('https://example.test/api', {
      headers: { 'cf-connecting-ip': `2001:db8::${(index + 1).toString(16)}` },
    });
    consumeRateLimit(request, scope, 1);
  }

  // The oldest bucket must have been evicted to preserve the hard 5,000-key cap.
  assert.equal(consumeRateLimit(first, scope, 1).allowed, true);
  assert.equal(consumeRateLimit(first, scope, 1).allowed, false);
  });
});
