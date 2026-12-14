import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import {
  parseBinanceLiquidationBatch,
  parseBinanceLiquidationEvent,
  verifyLiquidationBatchSignature,
} from '../lib/historical-futures-liquidations';

const envelope = (overrides: Record<string, unknown> = {}) => ({
  e: 'forceOrder',
  E: 1_700_000_000_100,
  o: {
    s: 'BTCUSDT', S: 'SELL', o: 'LIMIT', i: 123456,
    T: 1_700_000_000_000, ap: '65000.5', l: '0.012', z: '0.024',
    ...overrides,
  },
});

test('parses Binance force-order payload and derives liquidation side and fill notional', () => {
  const event = parseBinanceLiquidationEvent(envelope(), 1_700_000_001_000);
  assert.deepEqual(event, {
    symbol: 'BTCUSDT', orderId: '123456',
    eventTime: 1_700_000_000_100, tradeTime: 1_700_000_000_000,
    liquidationSide: 'LONG', orderSide: 'SELL', orderType: 'LIMIT',
    averagePrice: 65_000.5, lastFilledQuantity: 0.012,
    lastFillNotional: 780.006, cumulativeFilledQuantity: 0.024,
  });
  const short = parseBinanceLiquidationEvent({
    ...envelope(), o: { ...(envelope() as any).o, S: 'BUY' },
  }, 1_700_000_001_000);
  assert.equal(short.liquidationSide, 'SHORT');
});

test('rejects malformed, future, zero-size and invalid-side force-order payloads', () => {
  assert.throws(() => parseBinanceLiquidationEvent({ e: 'aggTrade' }, 1_700_000_001_000), /Unsupported/);
  assert.throws(() => parseBinanceLiquidationEvent(envelope({ S: 'HOLD' }), 1_700_000_001_000), /validation/);
  assert.throws(() => parseBinanceLiquidationEvent(envelope({ l: '0' }), 1_700_000_001_000), /validation/);
  assert.throws(() => parseBinanceLiquidationEvent({
    ...envelope(), E: 1_700_000_002_000,
  }, 1_700_000_001_000), /validation/);
});

test('batch parser rejects duplicate order execution identity and sorts valid events', () => {
  const a = envelope();
  const b = { ...envelope(), E: 1_700_000_000_300, o: { ...(envelope() as any).o, i: 123457, T: 1_700_000_000_200 } };
  const batch = parseBinanceLiquidationBatch([b, a], 1_700_000_001_000);
  assert.equal(batch[0].orderId, '123456');
  assert.throws(() => parseBinanceLiquidationBatch([a, a], 1_700_000_001_000), /duplicate/);
});

test('collector HMAC authenticates exact raw body and fails closed without secret', () => {
  const raw = JSON.stringify([envelope()]);
  const secret = 'test-secret-not-for-production';
  const signature = createHmac('sha256', secret).update(raw, 'utf8').digest('hex');
  assert.equal(verifyLiquidationBatchSignature(raw, signature, secret), true);
  assert.equal(verifyLiquidationBatchSignature(raw + ' ', signature, secret), false);
  assert.equal(verifyLiquidationBatchSignature(raw, signature, undefined), false);
  assert.equal(verifyLiquidationBatchSignature(raw, 'bad', secret), false);
});
