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
