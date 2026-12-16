import assert from 'node:assert/strict';
import test from 'node:test';
import adapter, { normalizeToobitSymbol, toobitContractSymbol } from '../lib/exchange/toobit';
import type { ExchangeCredentials } from '../lib/exchange/types';

const live: ExchangeCredentials = { apiKey: 'test-key', apiSecret: 'test-secret', environment: 'LIVE', accountType: 'FUTURES' };
const testnet: ExchangeCredentials = { ...live, environment: 'TESTNET' };

test('Toobit USDT-M contract symbols normalize without losing contract identity', () => {
  assert.equal(toobitContractSymbol('BTCUSDT'), 'BTC-SWAP-USDT');
  assert.equal(normalizeToobitSymbol('BTC-SWAP-USDT'), 'BTCUSDT');
  assert.throws(() => toobitContractSymbol('BTCUSD'), /Invalid Toobit/);
});

test('Toobit rejects Testnet and Spot before network access', async () => {
  await assert.rejects(adapter.getBalance({ ...live, accountType: 'SPOT' }), /USDT-M Futures/);
  await assert.rejects(adapter.getBalance(testnet), /LIVE read-only/);
});

test('Toobit order submission stays disabled until execution certification', async () => {
  await assert.rejects(() => adapter.createOrder(live, { symbol: 'BTCUSDT', side: 'BUY', type: 'MARKET', quantity: 1 }), /TOOBIT_LIVE_EXECUTION_DISABLED/);
});

test('Toobit order cancellation stays disabled in read-only mode', async () => {
  await assert.rejects(() => adapter.cancelOrder(live, 'BTCUSDT', '123'), /TOOBIT_LIVE_EXECUTION_DISABLED/);
});
