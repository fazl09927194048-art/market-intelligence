import test from 'node:test';
import assert from 'node:assert/strict';
import { buildRecoveryFindings, normalizeRecoveryPositions } from '../lib/trade-recovery';

const trade = { symbol: 'BTCUSDT', side: 'BUY', state: 'FILLED', filled_quantity: '0.5' };
const remote = { symbol: 'BTCUSDT', side: 'LONG', quantity: 0.5 };

test('normalizes Binance signed position amount and ignores zero positions', () => {
  const positions = normalizeRecoveryPositions({ positions: [
    { symbol: 'BTCUSDT', positionAmt: '0.5' },
    { symbol: 'ETHUSDT', positionAmt: '0' },
    { symbol: 'SOLUSDT', positionAmt: '-2' },
  ] });
  assert.deepEqual(positions.map((p: any) => [p.symbol, p.side, p.quantity]), [
    ['BTCUSDT', 'LONG', 0.5], ['SOLUSDT', 'SHORT', 2],
  ]);
});

test('fails closed when the exchange protection snapshot is incomplete', () => {
  const findings = buildRecoveryFindings({
    remotePositions: [remote], localTrades: [trade],
    protection: { complete: false, orders: [], blockers: ['adapter does not support native stops'] },
  });
  assert.equal(findings[0]?.code, 'PROTECTION_STATUS_UNKNOWN');
  assert.equal(findings[0]?.severity, 'CRITICAL');
});

test('does not accept a stop-loss with insufficient quantity coverage', () => {
  const findings = buildRecoveryFindings({
    remotePositions: [remote], localTrades: [trade],
    protection: { complete: true, orders: [{
      symbol: 'BTCUSDT', type: 'STOP_MARKET', side: 'SELL', reduceOnly: true,
      status: 'NEW', quantity: '0.2',
    }] },
  });
  assert.equal(findings[0]?.code, 'POSITION_UNPROTECTED');
});

test('accepts a verified active closing stop that covers the full position', () => {
  const findings = buildRecoveryFindings({
    remotePositions: [remote], localTrades: [trade],
    protection: { complete: true, orders: [{
      symbol: 'BTCUSDT', type: 'STOP_MARKET', side: 'SELL', reduceOnly: true,
      status: 'NEW', quantity: '0.5',
    }] },
  });
  assert.deepEqual(findings, []);
});

test('flags exchange positions without a local DRO trade', () => {
  const findings = buildRecoveryFindings({
    remotePositions: [remote], localTrades: [],
    protection: { complete: true, orders: [] },
  });
  assert.equal(findings[0]?.code, 'EXCHANGE_POSITION_UNTRACKED');
  assert.equal(findings[0]?.severity, 'CRITICAL');
});

test('rejects unknown position snapshot shapes', () => {
  assert.throws(() => normalizeRecoveryPositions({ data: [] }), /unknown shape/);
});
