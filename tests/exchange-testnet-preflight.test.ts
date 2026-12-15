import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateTestnetPreflight } from '../lib/exchange/testnet-preflight';

const market = (symbol: string) => ({
  symbol, status: 'TRADING', contractType: 'PERPETUAL', quoteAsset: 'USDT',
  filters: [
    { filterType: 'PRICE_FILTER', tickSize: '0.10' },
    { filterType: 'LOT_SIZE', stepSize: '0.001', minQty: '0.001' },
    { filterType: 'MARKET_LOT_SIZE', stepSize: '0.001', minQty: '0.001' },
    { filterType: 'MIN_NOTIONAL', notional: '5' },
  ],
});

test('passes read-only Futures Testnet preflight for valid USDT perpetual markets', () => {
  const result = evaluateTestnetPreflight({
    credentials: { environment: 'TESTNET', accountType: 'FUTURES' },
    connected: true,
    permissions: { marketData: true, accountRead: true, trading: true, withdrawals: false },
    markets: { symbols: [market('BTCUSDT'), market('ETHUSDT')] },
    symbols: ['BTCUSDT', 'ETHUSDT'],
  });
  assert.equal(result.ready, true);
  assert.equal(result.executionAllowed, false);
  assert.equal(result.blockers.length, 0);
});

test('blocks LIVE environment, Spot accounts and missing trading permission', () => {
  const result = evaluateTestnetPreflight({
    credentials: { environment: 'LIVE', accountType: 'SPOT' },
    connected: true,
    permissions: { marketData: true, accountRead: true, trading: false, withdrawals: false },
    markets: { symbols: [market('BTCUSDT')] },
    symbols: ['BTCUSDT'],
  });
  assert.equal(result.ready, false);
  assert.equal(result.executionAllowed, false);
  assert.ok(result.checks.some(c => c.id === 'testnet_environment' && !c.ok));
  assert.ok(result.checks.some(c => c.id === 'futures_account' && !c.ok));
  assert.ok(result.checks.some(c => c.id === 'trading_permission' && !c.ok));
});

test('blocks missing markets and incomplete exchange quantity filters', () => {
  const incomplete = market('BTCUSDT');
  incomplete.filters = incomplete.filters.filter(f => f.filterType !== 'MARKET_LOT_SIZE');
  const result = evaluateTestnetPreflight({
    credentials: { environment: 'TESTNET', accountType: 'FUTURES' },
    connected: true,
    permissions: { marketData: true, accountRead: true, trading: true, withdrawals: false },
    markets: { symbols: [incomplete] },
    symbols: ['BTCUSDT', 'DOGEUSDT'],
  });
  assert.equal(result.ready, false);
  assert.ok(result.blockers.some(x => x.includes('BTCUSDT failed')));
  assert.ok(result.blockers.some(x => x.includes('DOGEUSDT is absent')));
});

test('rejects invalid and excessive symbol requests', () => {
  const result = evaluateTestnetPreflight({
    credentials: { environment: 'TESTNET', accountType: 'FUTURES' },
    permissions: { marketData: true, accountRead: true, trading: true, withdrawals: false },
    markets: { symbols: [] },
    symbols: ['bad symbol'],
  });
  assert.equal(result.ready, false);
  assert.ok(result.checks.some(c => c.id === 'symbol_request' && !c.ok));
});
