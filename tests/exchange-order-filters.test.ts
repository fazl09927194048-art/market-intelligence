import test from 'node:test';
import assert from 'node:assert/strict';
import { validateFuturesOrderFilters } from '../lib/exchange/order-filters';

const market = {
  filters: [
    { filterType: 'PRICE_FILTER', minPrice: '0.1', maxPrice: '1000000', tickSize: '0.1' },
    { filterType: 'LOT_SIZE', minQty: '0.001', maxQty: '100', stepSize: '0.001' },
    { filterType: 'MARKET_LOT_SIZE', minQty: '0.001', maxQty: '50', stepSize: '0.001' },
    { filterType: 'MIN_NOTIONAL', notional: '5' },
  ],
};

test('accepts Futures limit orders aligned to exchange tick, lot and notional filters', () => {
  const result = validateFuturesOrderFilters({ market, orderType: 'LIMIT', quantity: 0.01, price: 60000 });
  assert.equal(result.valid, true);
  assert.equal(result.notional, 600);
});

test('rejects off-step quantity, off-tick price and below-minimum notional', () => {
  assert.equal(validateFuturesOrderFilters({ market, orderType: 'LIMIT', quantity: 0.0105, price: 60000 }).valid, false);
  assert.equal(validateFuturesOrderFilters({ market, orderType: 'LIMIT', quantity: 0.01, price: 60000.05 }).valid, false);
  assert.ok(validateFuturesOrderFilters({ market, orderType: 'LIMIT', quantity: 0.001, price: 100 }).blockers.some(x => x.includes('below the exchange minimum')));
});

test('market orders use MARKET_LOT_SIZE and require a reference price', () => {
  const valid = validateFuturesOrderFilters({ market, orderType: 'MARKET', quantity: 0.01, referencePrice: 60000 });
  assert.equal(valid.valid, true);
  const missingPrice = validateFuturesOrderFilters({ market, orderType: 'MARKET', quantity: 0.01 });
  assert.equal(missingPrice.valid, false);
  assert.ok(missingPrice.blockers.some(x => x.includes('reference price')));
});

test('rejects malformed or non-positive exchange filter bounds', () => {
  const malformed = {
    filters: [
      { filterType: 'PRICE_FILTER', minPrice: '-1', maxPrice: '100', tickSize: '0.1' },
      { filterType: 'LOT_SIZE', minQty: '0', maxQty: '100', stepSize: '0.001' },
      { filterType: 'MARKET_LOT_SIZE', minQty: '0', maxQty: '100', stepSize: '0.001' },
      { filterType: 'MIN_NOTIONAL', notional: '0' },
    ],
  };
  const result = validateFuturesOrderFilters({ market: malformed, orderType: 'LIMIT', quantity: 0.01, price: 10 });
  assert.equal(result.valid, false);
  assert.ok(result.blockers.some(x => x.includes('Quantity filter')));
  assert.ok(result.blockers.some(x => x.includes('Price filter')));
  assert.ok(result.blockers.some(x => x.includes('Minimum notional filter')));
});

test('fails closed when the required market quantity filter is missing', () => {
  const incomplete = { filters: market.filters.filter(x => x.filterType !== 'MARKET_LOT_SIZE') };
  const result = validateFuturesOrderFilters({ market: incomplete, orderType: 'MARKET', quantity: 0.01, referencePrice: 60000 });
  assert.equal(result.valid, false);
  assert.ok(result.blockers.some(x => x.includes('quantity filter is missing')));
});


test('converts base-asset quantity to Toobit contract quantity before LOT_SIZE validation', () => {
  const toobitMarket = {
    contractMultiplier: '0.001',
    filters: [
      { filterType: 'PRICE_FILTER', minPrice: '0.1', maxPrice: '1000000', tickSize: '0.1' },
      { filterType: 'LOT_SIZE', minQty: '1', maxQty: '100000', stepSize: '1' },
      { filterType: 'MARKET_LOT_SIZE', minQty: '1', maxQty: '100000', stepSize: '1' },
      { filterType: 'MIN_NOTIONAL', notional: '10' },
    ],
  };
  const accepted = validateFuturesOrderFilters({
    market: toobitMarket, orderType: 'LIMIT', quantity: 0.002, price: 10000,
  });
  assert.equal(accepted.valid, true);
  assert.equal(accepted.notional, 20);

  const offContractStep = validateFuturesOrderFilters({
    market: toobitMarket, orderType: 'LIMIT', quantity: 0.0025, price: 10000,
  });
  assert.equal(offContractStep.valid, false);
  assert.ok(offContractStep.blockers.some(x => x.includes('contract-multiplier conversion')));
});

test('fails closed for missing or invalid Toobit contract multiplier', () => {
  for (const multiplier of ['0', '-1', 'NaN']) {
    const result = validateFuturesOrderFilters({
      market: { ...market, contractMultiplier: multiplier },
      orderType: 'LIMIT', quantity: 0.01, price: 60000,
    });
    assert.equal(result.valid, false);
    assert.ok(result.blockers.some(x => x.includes('Contract multiplier')));
  }
});
