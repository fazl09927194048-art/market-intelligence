import test from 'node:test';
import assert from 'node:assert/strict';
import { isSameOriginRequest } from '../lib/origin-guard';

test('accepts requests with an exact matching origin', () => {
  const request = new Request('https://dro.example/api/trading/risk', {
    method: 'POST',
    headers: { origin: 'https://dro.example' },
  });
  assert.equal(isSameOriginRequest(request), true);
});

test('rejects missing, malformed, cross-host and cross-scheme origins', () => {
  const cases = [
    new Request('https://dro.example/api/trading/risk', { method: 'POST' }),
    new Request('https://dro.example/api/trading/risk', { method: 'POST', headers: { origin: 'not a URL' } }),
    new Request('https://dro.example/api/trading/risk', { method: 'POST', headers: { origin: 'https://attacker.example' } }),
    new Request('https://dro.example/api/trading/risk', { method: 'POST', headers: { origin: 'http://dro.example' } }),
    new Request('https://dro.example:8443/api/trading/risk', { method: 'POST', headers: { origin: 'https://dro.example' } }),
  ];
  for (const request of cases) assert.equal(isSameOriginRequest(request), false);
});
