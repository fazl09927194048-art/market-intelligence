import test from 'node:test';
import assert from 'node:assert/strict';
import { toobitArrayData } from '../lib/exchange/toobit';

test('accepts verified Toobit array payloads and wrapped arrays', () => {
  assert.deepEqual(toobitArrayData([]), []);
  assert.deepEqual(toobitArrayData([{ id: '1' }]), [{ id: '1' }]);
  assert.deepEqual(toobitArrayData({ data: [{ id: '2' }] }), [{ id: '2' }]);
});

test('rejects malformed or missing list payloads instead of treating them as empty', () => {
  for (const value of [null, undefined, {}, { data: null }, { data: {} }, '']) {
    assert.throws(() => toobitArrayData(value), /TOOBIT_INVALID_ARRAY_RESPONSE/);
  }
});
