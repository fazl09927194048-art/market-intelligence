import test from 'node:test';
import assert from 'node:assert/strict';
import { assessTestnetReconciliation } from '../lib/exchange/testnet-reconciliation';
import { classifyBinanceOrderLookupError } from '../lib/exchange/order-lookup';

const ids = { entry: 'ENTRY-1', stop: 'STOP-1', takeProfit: 'TP-1' };
function base(overrides: Record<string, unknown> = {}) {
  const entry = { side: 'BUY', status: 'FILLED', executedQty: '0.01', avgPrice: '60000' };
  const openOrders = [
    { clientOrderId: ids.stop, type: 'STOP_MARKET', status: 'NEW', side: 'SELL', positionSide: 'BOTH', closePosition: true, workingType: 'MARK_PRICE', stopPrice: '59000' },
    { clientOrderId: ids.takeProfit, type: 'TAKE_PROFIT_MARKET', status: 'NEW', side: 'SELL', positionSide: 'BOTH', closePosition: true, workingType: 'MARK_PRICE', stopPrice: '62000' },
  ];
  return {
    intent: 'TESTNET_ORDER_HARNESS',
    clientOrderIds: ids,
    expectedProtectionPrices: { stop: 59000, takeProfit: 62000 },
    observations: [{ requestedClientOrderId: ids.entry, order: entry, lookup: 'FOUND' as const }],
    openOrders,
    openOrdersAvailable: true,
    position: { positionAmt: '0.01', entryPrice: '60000', leverage: '2' },
    positionsAvailable: true,
    ...overrides,
  };
}

test('confirms only complete read-only observations and correctly aligned protection', () => {
  const result = assessTestnetReconciliation(base());
  assert.equal(result.conclusive, true);
  assert.equal(result.state, 'OBSERVATIONS_COMPLETE_REVIEW_REQUIRED');
  assert.equal(result.protections?.stopVisible, true);
  assert.equal(result.protections?.takeProfitVisible, true);
});

test('flags a live position when stop protection is missing', () => {
  const result = assessTestnetReconciliation(base({
    openOrders: [{ clientOrderId: ids.takeProfit, type: 'TAKE_PROFIT_MARKET', status: 'NEW', side: 'SELL', closePosition: true }],
  }));
  assert.equal(result.state, 'UNPROTECTED_POSITION');
});

test('does not count protection with wrong side or without closePosition', () => {
  const result = assessTestnetReconciliation(base({
    openOrders: [
      { clientOrderId: ids.stop, type: 'STOP_MARKET', status: 'NEW', side: 'BUY', closePosition: true },
      { clientOrderId: ids.takeProfit, type: 'TAKE_PROFIT_MARKET', status: 'NEW', side: 'SELL', closePosition: false },
    ],
  }));
  assert.equal(result.state, 'UNPROTECTED_POSITION');
  assert.equal(result.protections?.stopVisible, false);
  assert.equal(result.protections?.takeProfitVisible, false);
});

test('keeps unavailable order lookups unresolved even when other snapshots look healthy', () => {
  const result = assessTestnetReconciliation(base({
    observations: [{ requestedClientOrderId: ids.entry, order: null, lookup: 'UNAVAILABLE' as const }],
  }));
  assert.equal(result.conclusive, false);
  assert.equal(result.state, 'RECONCILIATION_REQUIRED');
});

test('detects partial fill after a canceled entry remainder', () => {
  const result = assessTestnetReconciliation(base({
    observations: [{ requestedClientOrderId: ids.entry, order: { side: 'BUY', status: 'CANCELED', executedQty: '0.004', avgPrice: '60010' }, lookup: 'FOUND' as const }],
    openOrders: [],
  }));
  assert.equal(result.entryFill.partialFill, true);
  assert.equal(result.entryFill.executedQty, '0.004');
  assert.equal(result.state, 'UNPROTECTED_POSITION');
});

test('flags position direction mismatch and malformed position amount', () => {
  const mismatch = assessTestnetReconciliation(base({ position: { positionAmt: '-0.01' } }));
  assert.equal(mismatch.state, 'POSITION_SIDE_MISMATCH');
  const malformed = assessTestnetReconciliation(base({ position: { positionAmt: 'not-a-number' } }));
  assert.equal(malformed.conclusive, false);
  assert.equal(malformed.state, 'RECONCILIATION_REQUIRED');
});

test('does not call an absent position a live unprotected position', () => {
  const result = assessTestnetReconciliation(base({ position: { positionAmt: '0' }, openOrders: [] }));
  assert.equal(result.conclusive, true);
  assert.equal(result.state, 'OBSERVATIONS_COMPLETE_REVIEW_REQUIRED');
});

test('does not flag a long position as direction-mismatched during a SELL reduce-only partial close', () => {
  const result = assessTestnetReconciliation(base({
    intent: 'TESTNET_PARTIAL_CLOSE',
    clientOrderIds: { entry: 'CLOSE-1' },
    observations: [{
      requestedClientOrderId: 'CLOSE-1',
      order: { side: 'SELL', status: 'FILLED', executedQty: '0.004', avgPrice: '60010' },
      lookup: 'FOUND' as const,
    }],
    openOrders: [],
    position: { positionAmt: '0.006', entryPrice: '60000', leverage: '2' },
  }));
  assert.equal(result.conclusive, true);
  assert.equal(result.position.directionMatchesEntry, true);
  assert.notEqual(result.state, 'POSITION_SIDE_MISMATCH');
});

test('does not flag a short position as direction-mismatched during a BUY reduce-only partial close', () => {
  const result = assessTestnetReconciliation(base({
    intent: 'TESTNET_PARTIAL_CLOSE',
    clientOrderIds: { entry: 'CLOSE-2' },
    observations: [{
      requestedClientOrderId: 'CLOSE-2',
      order: { side: 'BUY', status: 'FILLED', executedQty: '0.004', avgPrice: '59990' },
      lookup: 'FOUND' as const,
    }],
    openOrders: [],
    position: { positionAmt: '-0.006', entryPrice: '60000', leverage: '2' },
  }));
  assert.equal(result.conclusive, true);
  assert.equal(result.position.directionMatchesEntry, true);
  assert.notEqual(result.state, 'POSITION_SIDE_MISMATCH');
});

test('keeps a definitive not-found lookup unresolved and never treats it as a safe retry signal', () => {
  const result = assessTestnetReconciliation(base({
    observations: [{ requestedClientOrderId: ids.entry, order: null, lookup: 'NOT_FOUND' as const }],
  }));
  assert.equal(result.conclusive, false);
  assert.equal(result.state, 'RECONCILIATION_REQUIRED');
});

test('keeps transient exchange lookup failures unresolved', () => {
  const result = assessTestnetReconciliation(base({
    observations: [{ requestedClientOrderId: ids.entry, order: null, lookup: 'UNAVAILABLE' as const }],
  }));
  assert.equal(result.conclusive, false);
  assert.equal(result.state, 'RECONCILIATION_REQUIRED');
});

test('classifies Binance order-not-found separately from ambiguous transport failures', () => {
  assert.equal(classifyBinanceOrderLookupError(new Error('BINANCE_-2013: Order does not exist.')), 'NOT_FOUND');
  assert.equal(classifyBinanceOrderLookupError(new Error('BINANCE_429: Too many requests')), 'UNAVAILABLE');
  assert.equal(classifyBinanceOrderLookupError(new Error('The operation was aborted')), 'UNAVAILABLE');
  assert.equal(classifyBinanceOrderLookupError('unexpected response'), 'UNAVAILABLE');
});

test('does not confirm protection when trigger price or working type differs from persisted plan', () => {
  const result = assessTestnetReconciliation(base({
    openOrders: [
      { clientOrderId: ids.stop, type: 'STOP_MARKET', status: 'NEW', side: 'SELL', positionSide: 'BOTH', closePosition: true, workingType: 'MARK_PRICE', stopPrice: '58000' },
      { clientOrderId: ids.takeProfit, type: 'TAKE_PROFIT_MARKET', status: 'NEW', side: 'SELL', positionSide: 'BOTH', closePosition: true, workingType: 'CONTRACT_PRICE', stopPrice: '62000' },
    ],
  }));
  assert.equal(result.protections?.stopVisible, false);
  assert.equal(result.protections?.takeProfitVisible, false);
  assert.equal(result.state, 'UNPROTECTED_POSITION');
});

test('inspects active PROTECTED commands after restart and flags orphaned protections when flat', () => {
  const result = assessTestnetReconciliation(base({
    position: { positionAmt: '0', entryPrice: '60000', leverage: '2' },
    openOrders: [
      { clientOrderId: ids.stop, type: 'STOP_MARKET', status: 'NEW', side: 'SELL', positionSide: 'BOTH', closePosition: true, workingType: 'MARK_PRICE', stopPrice: '59000' },
    ],
  }));
  assert.equal(result.conclusive, true);
  assert.equal(result.state, 'ORPHANED_PROTECTION_ORDERS');
  assert.equal(result.protections?.stopVisible, true);
  assert.equal(result.protections?.takeProfitVisible, false);
});

test('accepts a partially-filled native protection as still visible during recovery inspection', () => {
  const result = assessTestnetReconciliation(base({
    openOrders: [
      { clientOrderId: ids.stop, type: 'STOP_MARKET', status: 'PARTIALLY_FILLED', side: 'SELL', positionSide: 'BOTH', closePosition: true, workingType: 'MARK_PRICE', stopPrice: '59000' },
      { clientOrderId: ids.takeProfit, type: 'TAKE_PROFIT_MARKET', status: 'NEW', side: 'SELL', positionSide: 'BOTH', closePosition: true, workingType: 'MARK_PRICE', stopPrice: '62000' },
    ],
  }));
  assert.equal(result.protections?.stopVisible, true);
  assert.equal(result.protections?.takeProfitVisible, true);
});


test('treats a missing symbol position row as inconclusive rather than a flat position', () => {
  const result = assessTestnetReconciliation(base({ position: null, openOrders: [] }));
  assert.equal(result.conclusive, false);
  assert.equal(result.state, 'RECONCILIATION_REQUIRED');
  assert.equal(result.position.amount, null);
});


test('treats a present symbol row without positionAmt as inconclusive, not flat', () => {
  const result = assessTestnetReconciliation(base({ position: { entryPrice: '60000' }, openOrders: [] }));
  assert.equal(result.conclusive, false);
  assert.equal(result.state, 'RECONCILIATION_REQUIRED');
  assert.equal(result.position.amount, null);
});

test('treats an empty positionAmt as inconclusive, not flat', () => {
  const result = assessTestnetReconciliation(base({ position: { positionAmt: '' }, openOrders: [] }));
  assert.equal(result.conclusive, false);
  assert.equal(result.state, 'RECONCILIATION_REQUIRED');
  assert.equal(result.position.amount, null);
});
