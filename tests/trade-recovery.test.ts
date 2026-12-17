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
      symbol: 'BTCUSDT', type: 'STOP_MARKET', side: 'SELL', positionSide: 'BOTH', reduceOnly: true,
      status: 'NEW', quantity: '0.2',
    }] },
  });
  assert.equal(findings[0]?.code, 'POSITION_UNPROTECTED');
});

test('accepts a verified active closing stop that covers the full position', () => {
  const findings = buildRecoveryFindings({
    remotePositions: [remote], localTrades: [trade],
    protection: { complete: true, orders: [{
      symbol: 'BTCUSDT', type: 'STOP_MARKET', side: 'SELL', positionSide: 'BOTH', reduceOnly: true,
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

test('flags exchange and local position quantity mismatches', () => {
  const findings = buildRecoveryFindings({
    remotePositions: [{ ...remote, quantity: 0.8 }],
    localTrades: [{ ...trade, remaining_quantity: '0.5' }],
    protection: { complete: true, orders: [{
      symbol: 'BTCUSDT', type: 'STOP_MARKET', side: 'SELL', positionSide: 'BOTH', reduceOnly: true,
      status: 'NEW', quantity: '0.8',
    }] },
  });
  assert.equal(findings[0]?.code, 'POSITION_QUANTITY_MISMATCH');
  assert.equal(findings[0]?.severity, 'CRITICAL');
});

test('keeps partially filled canceled trades in exposure reconciliation when remaining quantity is non-zero', () => {
  const findings = buildRecoveryFindings({
    remotePositions: [remote],
    localTrades: [{ ...trade, state: 'CANCELED', filled_quantity: '0.5', closed_quantity: '0', remaining_quantity: '0.5' }],
    protection: { complete: true, orders: [{
      symbol: 'BTCUSDT', type: 'STOP_MARKET', side: 'SELL', positionSide: 'BOTH', reduceOnly: true,
      status: 'NEW', quantity: '0.5',
    }] },
  });
  assert.deepEqual(findings, []);
});


test('fails closed when a non-empty exchange position has malformed quantity', () => {
  assert.throws(() => normalizeRecoveryPositions({ positions: [
    { symbol: 'BTCUSDT', positionAmt: 'not-a-number' },
  ] }), /malformed/);
});

test('accepts native string booleans from Binance protection snapshots', () => {
  const findings = buildRecoveryFindings({
    remotePositions: [remote],
    localTrades: [trade],
    protection: { complete: true, orders: [{
      symbol: 'BTCUSDT', type: 'STOP_MARKET', side: 'SELL', positionSide: 'BOTH',
      reduceOnly: 'true', closePosition: 'false', status: 'NEW', origQty: '0.5',
    }] },
  });
  assert.deepEqual(findings, []);
});

test('does not mark a malformed position row as flat', () => {
  assert.throws(() => normalizeRecoveryPositions({ positions: [
    { symbol: 'ETHUSDT', positionAmt: '', quantity: 'bad', positionSide: 'LONG' },
  ] }), /malformed/);
});


test('does not trust a protective order when native status or closing direction is missing', () => {
  const findings = buildRecoveryFindings({
    remotePositions: [remote],
    localTrades: [trade],
    protection: { complete: true, orders: [{
      symbol: 'BTCUSDT', type: 'STOP_MARKET', reduceOnly: true, quantity: '0.5',
    }] },
  });
  assert.equal(findings[0]?.code, 'POSITION_UNPROTECTED');
});


test('accepts a correctly directed hedge-mode stop for its matching position side', () => {
  const findings = buildRecoveryFindings({
    remotePositions: [remote],
    localTrades: [trade],
    protection: { complete: true, orders: [{
      symbol: 'BTCUSDT', type: 'STOP_MARKET', side: 'SELL', positionSide: 'LONG',
      status: 'NEW', quantity: '0.5', reduceOnly: false,
    }] },
  });
  assert.deepEqual(findings, []);
});
