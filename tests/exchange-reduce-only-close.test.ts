import test from 'node:test';
import assert from 'node:assert/strict';
import { buildFuturesReduceOnlyClosePlan } from '../lib/exchange/reduce-only-close';

const market = { filters: [
  { filterType: 'PRICE_FILTER', minPrice: '0.1', maxPrice: '1000000', tickSize: '0.1' },
  { filterType: 'LOT_SIZE', minQty: '0.001', maxQty: '100', stepSize: '0.001' },
  { filterType: 'MARKET_LOT_SIZE', minQty: '0.001', maxQty: '50', stepSize: '0.001' },
  { filterType: 'MIN_NOTIONAL', notional: '5' },
] };

test('plans a partial close for a One-way long position using reduceOnly SELL', () => {
  const result = buildFuturesReduceOnlyClosePlan({
    symbol: 'BTCUSDT', positionAmount: 0.02, requestedQuantity: 0.005,
    referencePrice: 60000, market, positionMode: 'ONE_WAY', positionSide: 'BOTH',
  });
  assert.equal(result.ok, true);
  assert.deepEqual(result.order, {
    symbol: 'BTCUSDT', side: 'SELL', type: 'MARKET', quantity: 0.005,
    reduceOnly: true, positionSide: 'BOTH',
  });
});

test('plans a partial close for a One-way short position using reduceOnly BUY', () => {
  const result = buildFuturesReduceOnlyClosePlan({
    symbol: 'BTCUSDT', positionAmount: -0.02, requestedQuantity: 0.005,
    referencePrice: 60000, market, positionMode: 'ONE_WAY', positionSide: 'BOTH',
  });
  assert.equal(result.ok, true);
  assert.equal(result.order?.side, 'BUY');
  assert.equal(result.order?.reduceOnly, true);
});

test('rejects close quantity above actual position, zero positions and invalid step sizes', () => {
  const tooLarge = buildFuturesReduceOnlyClosePlan({
    symbol: 'BTCUSDT', positionAmount: 0.01, requestedQuantity: 0.02,
    referencePrice: 60000, market, positionMode: 'ONE_WAY', positionSide: 'BOTH',
  });
  assert.equal(tooLarge.ok, false);
  const flat = buildFuturesReduceOnlyClosePlan({
    symbol: 'BTCUSDT', positionAmount: 0, requestedQuantity: 0.001,
    referencePrice: 60000, market, positionMode: 'ONE_WAY', positionSide: 'BOTH',
  });
  assert.equal(flat.ok, false);
  const offStep = buildFuturesReduceOnlyClosePlan({
    symbol: 'BTCUSDT', positionAmount: 0.02, requestedQuantity: 0.0015,
    referencePrice: 60000, market, positionMode: 'ONE_WAY', positionSide: 'BOTH',
  });
  assert.equal(offStep.ok, false);
});

test('plans Hedge Mode LONG and SHORT leg closes without reduceOnly', () => {
  const long = buildFuturesReduceOnlyClosePlan({
    symbol: 'BTCUSDT', positionAmount: 0.02, requestedQuantity: 0.005,
    referencePrice: 60000, market, positionMode: 'HEDGE', positionSide: 'LONG',
  });
  assert.equal(long.ok, true);
  assert.deepEqual(long.order, {
    symbol: 'BTCUSDT', side: 'SELL', type: 'MARKET', quantity: 0.005,
    positionSide: 'LONG',
  });
  assert.equal(Object.hasOwn(long.order || {}, 'reduceOnly'), false);

  const short = buildFuturesReduceOnlyClosePlan({
    symbol: 'BTCUSDT', positionAmount: -0.02, requestedQuantity: 0.005,
    referencePrice: 60000, market, positionMode: 'HEDGE', positionSide: 'SHORT',
  });
  assert.equal(short.ok, true);
  assert.deepEqual(short.order, {
    symbol: 'BTCUSDT', side: 'BUY', type: 'MARKET', quantity: 0.005,
    positionSide: 'SHORT',
  });
  assert.equal(Object.hasOwn(short.order || {}, 'reduceOnly'), false);
});

test('fails closed when Hedge Mode position leg is absent or BOTH', () => {
  for (const positionSide of [undefined, 'BOTH'] as Array<'BOTH' | undefined>) {
    const result = buildFuturesReduceOnlyClosePlan({
      symbol: 'BTCUSDT', positionAmount: 0.02, requestedQuantity: 0.005,
      referencePrice: 60000, market, positionMode: 'HEDGE', positionSide,
    } as any);
    assert.equal(result.ok, false);
    assert.ok(result.blockers.some(x => x.includes('explicit LONG or SHORT')));
  }
});

test('fails closed when One-way mode is given a Hedge leg', () => {
  const result = buildFuturesReduceOnlyClosePlan({
    symbol: 'BTCUSDT', positionAmount: 0.02, requestedQuantity: 0.005,
    referencePrice: 60000, market, positionMode: 'ONE_WAY', positionSide: 'LONG',
  });
  assert.equal(result.ok, false);
  assert.ok(result.blockers.some(x => x.includes('BOTH')));
});

test('fails closed when Hedge position side conflicts with signed position amount', () => {
  for (const [positionAmount, positionSide] of [[-0.02, 'LONG'], [0.02, 'SHORT']] as const) {
    const result = buildFuturesReduceOnlyClosePlan({
      symbol: 'BTCUSDT', positionAmount, requestedQuantity: 0.005,
      referencePrice: 60000, market, positionMode: 'HEDGE', positionSide,
    });
    assert.equal(result.ok, false);
    assert.ok(result.blockers.some(x => x.includes('does not match')));
  }
});

test('fails closed when position mode or side is not supplied', () => {
  const missingMode = buildFuturesReduceOnlyClosePlan({
    symbol: 'BTCUSDT', positionAmount: 0.02, requestedQuantity: 0.005,
    referencePrice: 60000, market, positionSide: 'BOTH',
  } as any);
  const missingSide = buildFuturesReduceOnlyClosePlan({
    symbol: 'BTCUSDT', positionAmount: 0.02, requestedQuantity: 0.005,
    referencePrice: 60000, market, positionMode: 'ONE_WAY',
  } as any);
  assert.equal(missingMode.ok, false);
  assert.equal(missingSide.ok, false);
});
