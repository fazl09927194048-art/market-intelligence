import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const worker = readFileSync(new URL('../public/sw.js', import.meta.url), 'utf8');

test('service worker does not persist personalized HTML navigation responses', () => {
  assert.match(worker, /if\(request\.mode==='navigate'\)/);
  assert.match(worker, /fetch\(request\)\.catch\(\(\)=>caches\.match\('\/offline\.html'\)\)/);
  assert.match(worker, /Never cache HTML documents/);
  assert.doesNotMatch(worker, /cache\.put\(request,response\.clone\(\)\).*navigate/s);
});

test('offline fallback is generic and warns that account data is not cached', () => {
  const offline = readFileSync(new URL('../public/offline.html', import.meta.url), 'utf8');
  assert.match(offline, /You’re offline/);
  assert.match(offline, /does not display cached account or trading information/);
});
