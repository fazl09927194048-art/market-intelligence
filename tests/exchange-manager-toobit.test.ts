import assert from 'node:assert/strict';
import test from 'node:test';
import { getExchangeAdapter } from '../lib/exchange/manager';

test('ExchangeManager registers Binance and Toobit under the shared adapter contract', () => {
  assert.equal(getExchangeAdapter('binance').name, 'binance');
  assert.equal(getExchangeAdapter('toobit').name, 'toobit');
  assert.equal(getExchangeAdapter('TOOBIT').name, 'toobit');
  assert.throws(() => getExchangeAdapter('unsupported'), /Unsupported exchange/);
});

test('Toobit is registered as a read-only adapter, not an execution-capable venue', async () => {
  const adapter = getExchangeAdapter('toobit');
  await assert.rejects(adapter.createOrder({
    apiKey: 'key', apiSecret: 'secret', accountType: 'FUTURES', environment: 'LIVE',
  }, {
    symbol: 'BTCUSDT', side: 'BUY', type: 'MARKET', quantity: 1,
  }), /TOOBIT_LIVE_EXECUTION_DISABLED/);
});
