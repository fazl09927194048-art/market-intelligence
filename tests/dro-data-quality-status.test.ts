import test from 'node:test';
import assert from 'node:assert/strict';
import {
  areAllDataSourcesHealthy,
  classifyDataQualityStatus,
} from '../lib/dro-data-quality-status';

test('classifies every healthy source status consistently, including CONNECTED', () => {
  for (const value of ['AVAILABLE', 'COVERED', 'HEALTHY', 'CONNECTED']) {
    assert.equal(classifyDataQualityStatus(value), 'HEALTHY');
  }
});

test('distinguishes incomplete from unavailable evidence', () => {
  for (const value of ['INCOMPLETE', 'STALE_OR_INCOMPLETE', 'UNHEALTHY']) {
    assert.equal(classifyDataQualityStatus(value), 'INCOMPLETE');
  }
  for (const value of [undefined, null, '', 'UNKNOWN', 42]) {
    assert.equal(classifyDataQualityStatus(value), 'UNAVAILABLE');
  }
});

test('overall status requires a non-empty set of exclusively healthy sources', () => {
  assert.equal(areAllDataSourcesHealthy({ database: 'AVAILABLE', collector: 'CONNECTED' }), true);
  assert.equal(areAllDataSourcesHealthy({ database: 'AVAILABLE', collector: 'INCOMPLETE' }), false);
  assert.equal(areAllDataSourcesHealthy({ database: 'AVAILABLE', collector: 'UNKNOWN' }), false);
  assert.equal(areAllDataSourcesHealthy({}), false);
});
