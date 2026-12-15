import test from 'node:test';
import assert from 'node:assert/strict';
import { buildFuturesReduceOnlyClosePlan } from '../lib/exchange/reduce-only-close';

const market = { filters: [
  { filterType: 'PRICE_FILTER', minPrice: '0.1', maxPrice: '1000000', tickSize: '0.1' },
  { filterType: 'LOT_SIZE', minQty: '0.001', maxQty: '100', stepSize: '0.001' },
  { filterType: 'MARKET_LOT_SIZE', minQty: '0.001', maxQty: '50', stepSize: '0.001' },
  { filterType: 'MIN_NOTIONAL', notional: '5' },
] };

test('plans a partial close for a long position using reduceOnly SELL', () => {
  const result = buildFuturesReduceOnlyClosePlan({
    symbol: 'BTCUSDT', positionAmount: 0.02, requestedQuantity: 0.005,
    referencePrice: 60000, market,
  });
  assert.equal(result.ok, true);
  assert.deepEqual(result.order, {
    symbol: 'BTCUSDT', side: 'SELL', type: 'MARKET', quantity: 0.005,
    reduceOnly: true, positionSide: 'BOTH',
  });
});

test('plans a partial close for a short position using reduceOnly BUY', () => {
  const result = buildFuturesReduceOnlyClosePlan({
    symbol: 'BTCUSDT', positionAmount: -0.02, requestedQuantity: 0.005,
    referencePrice: 60000, market,
  });
  assert.equal(result.ok, true);
  assert.equal(result.order?.side, 'BUY');
  assert.equal(result.order?.reduceOnly, true);
});

test('rejects close quantity above actual position, zero positions and invalid step sizes', () => {
  const tooLarge = buildFuturesReduceOnlyClosePlan({
    symbol: 'BTCUSDT', positionAmount: 0.01, requestedQuantity: 0.02,
    referencePrice: 60000, market,
  });
  assert.equal(tooLarge.ok, false);
  const flat = buildFuturesReduceOnlyClosePlan({
    symbol: 'BTCUSDT', positionAmount: 0, requestedQuantity: 0.001,
    referencePrice: 60000, market,
  });
  assert.equal(flat.ok, false);
  const offStep = buildFuturesReduceOnlyClosePlan({
    symbol: 'BTCUSDT', positionAmount: 0.02, requestedQuantity: 0.0015,
    referencePrice: 60000, market,
  });
  assert.equal(offStep.ok, false);
});
