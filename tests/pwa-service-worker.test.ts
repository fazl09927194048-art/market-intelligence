import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const worker = readFileSync(new URL('../public/sw.js', import.meta.url), 'utf8');

test('service worker does not persist personalized HTML navigation responses', () => {
  assert.match(worker, /if\(request\.mode==='navigate'\)/);
  assert.match(worker, /fetch\(request\)\.then\(response=>/);
  assert.match(worker, /\.catch\(\(\)=>caches\.match\('\/offline\.html'\)\)/);
  assert.match(worker, /Never cache HTML documents/);
  const navigationHandler = worker.split("if(request.mode==='navigate'){")[1]?.split('\n }')[0] || '';
  assert.ok(navigationHandler, 'navigation handler must exist');
  assert.doesNotMatch(navigationHandler, /cache\.put/);
});

test('offline fallback is Persian, generic and warns that account data is not cached', () => {
  const offline = readFileSync(new URL('../public/offline.html', import.meta.url), 'utf8');
  assert.match(offline, /ارتباط با DRO موقتاً برقرار نیست/);
  assert.match(offline, /اطلاعات حساب و معاملات ذخیره یا نمایش داده نمی‌شود/);
  assert.match(offline, /به معنی آفلاین بودن گوشی نیست/);
});
