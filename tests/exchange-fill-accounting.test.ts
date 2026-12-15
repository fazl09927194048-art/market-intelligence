import test from 'node:test';
import assert from 'node:assert/strict';
import { aggregateBinanceFills } from '../lib/exchange/fill-accounting';

test('aggregates execution quantity, weighted average, realized PnL and commissions by asset', () => {
  const result = aggregateBinanceFills([
    { id: 1, qty: '0.2', price: '100', quoteQty: '20', commission: '0.01', commissionAsset: 'USDT', realizedPnl: '0' },
    { id: 2, qty: '0.3', price: '110', quoteQty: '33', commission: '0.00001', commissionAsset: 'BNB', realizedPnl: '1.5' },
  ]);
  assert.equal(result.complete, true);
  assert.equal(result.fillCount, 2);
  assert.equal(result.executedQuantity, 0.5);
  assert.equal(result.quoteQuantity, 53);
  assert.equal(result.averagePrice, 106);
  assert.equal(result.realizedPnl, 1.5);
  assert.deepEqual(result.commissionsByAsset, { USDT: 0.01, BNB: 0.00001 });
});

test('does not combine different commission assets into a fake quote-currency fee', () => {
  const result = aggregateBinanceFills([
    { id: 1, qty: '1', price: '10', commission: '0.1', commissionAsset: 'BNB' },
    { id: 2, qty: '1', price: '11', commission: '0.2', commissionAsset: 'USDT' },
  ]);
  assert.equal(result.complete, true);
  assert.equal(Object.keys(result.commissionsByAsset).length, 2);
  assert.equal('totalFee' in result, false);
});

test('marks malformed, duplicate and empty fills incomplete', () => {
  const malformed = aggregateBinanceFills([{ id: 1, qty: '-1', price: '2', commission: '0', commissionAsset: 'USDT' }]);
  assert.equal(malformed.complete, false);
  assert.equal(malformed.fillCount, 0);
  const duplicate = aggregateBinanceFills([
    { id: 1, qty: '1', price: '2', commission: '0', commissionAsset: 'USDT' },
    { id: 1, qty: '1', price: '2', commission: '0', commissionAsset: 'USDT' },
  ]);
  assert.equal(duplicate.complete, false);
  assert.equal(aggregateBinanceFills([]).complete, false);
});

test('does not mark a full page complete because older fills may be truncated', () => {
  const rows = Array.from({ length: 1000 }, (_, id) => ({
    id, qty: '1', price: '2', commission: '0', commissionAsset: 'USDT',
  }));
  const result = aggregateBinanceFills(rows);
  assert.equal(result.complete, false);
  assert.ok(result.blockers.some(reason => reason.includes('pagination')));
});
