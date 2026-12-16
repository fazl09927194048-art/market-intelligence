import test from 'node:test';
import assert from 'node:assert/strict';
import { validateBinanceOrderFilters } from '../lib/exchange/binance-filters';

const market = { symbol: 'BTCUSDT', status: 'TRADING', filters: [
  { filterType: 'LOT_SIZE', minQty: '0.001', maxQty: '100', stepSize: '0.001' },
  { filterType: 'MARKET_LOT_SIZE', minQty: '0.001', maxQty: '50', stepSize: '0.001' },
  { filterType: 'MIN_NOTIONAL', minNotional: '5', applyToMarket: true }
] };

test('accepts exact quantity increments and sufficient notional', () => {
  assert.doesNotThrow(() => validateBinanceOrderFilters({ market, quantity: '0.012', price: '60000', marketOrder: false }));
});
test('rejects quantity that is not aligned to stepSize without rounding it', () => {
  assert.throws(() => validateBinanceOrderFilters({ market, quantity: '0.0125', price: '60000', marketOrder: false }), /BINANCE_LOT_SIZE/);
});
test('rejects quantity below minQty or above maxQty', () => {
  assert.throws(() => validateBinanceOrderFilters({ market, quantity: '0.0001', price: '60000', marketOrder: false }), /BINANCE_LOT_SIZE/);
  assert.throws(() => validateBinanceOrderFilters({ market, quantity: '101', price: '60000', marketOrder: false }), /BINANCE_LOT_SIZE/);
});
test('uses MARKET_LOT_SIZE for market orders when supplied', () => {
  const restricted = { ...market, filters: market.filters.map(f => f.filterType === 'MARKET_LOT_SIZE' ? { ...f, maxQty: '0.01' } : f) };
  assert.throws(() => validateBinanceOrderFilters({ market: restricted, quantity: '0.02', price: '60000', marketOrder: true }), /BINANCE_LOT_SIZE/);
});
test('rejects orders below minimum notional and unknown filter metadata', () => {
  assert.throws(() => validateBinanceOrderFilters({ market, quantity: '0.001', price: '1000', marketOrder: false }), /BINANCE_MIN_NOTIONAL/);
  assert.throws(() => validateBinanceOrderFilters({ market: undefined, quantity: '1', price: '10', marketOrder: false }), /BINANCE_FILTERS_UNAVAILABLE/);
});
test('uses quote quantity for spot market notional checks', () => {
  assert.doesNotThrow(() => validateBinanceOrderFilters({ market, quoteQuantity: '10', marketOrder: true }));
  assert.throws(() => validateBinanceOrderFilters({ market, quoteQuantity: '4.99', marketOrder: true }), /BINANCE_MIN_NOTIONAL/);
});

test('accepts small decimal quantities represented with scientific notation', () => {
  const tinyMarket = { symbol: 'TINYUSDT', status: 'TRADING', filters: [
    { filterType: 'LOT_SIZE', minQty: '0.0000001', maxQty: '1', stepSize: '0.0000001' }
  ] };
  assert.doesNotThrow(() => validateBinanceOrderFilters({ market: tinyMarket, quantity: 1e-7, marketOrder: false }));
});
