import test from 'node:test';
import assert from 'node:assert/strict';
import { assessSnapshotFreshness } from '../lib/market';

test('marks recent provider source timestamps as live', () => {
  const now = Date.now();
  const result = assessSnapshotFreshness(new Date(now - 30_000).toISOString(), now);
  assert.equal(result.quality, 'live');
  assert.equal(result.freshnessMs, 30_000);
});

test('marks provider timestamps older than the freshness window as stale', () => {
  const now = Date.now();
  const result = assessSnapshotFreshness(new Date(now - 180_000).toISOString(), now);
  assert.equal(result.quality, 'stale');
  assert.equal(result.freshnessMs, 180_000);
});

test('rejects invalid and implausibly future provider timestamps as stale', () => {
  const now = Date.now();
  assert.equal(assessSnapshotFreshness('not-a-timestamp', now).quality, 'stale');
  assert.equal(assessSnapshotFreshness(new Date(now + 60_000).toISOString(), now).quality, 'stale');
  assert.equal(assessSnapshotFreshness(new Date(now + 10_000).toISOString(), now).quality, 'live');
});
