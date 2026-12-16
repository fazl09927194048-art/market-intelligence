import test from 'node:test';
import assert from 'node:assert/strict';
import { assessTestnetCloseProtection } from '../lib/exchange/testnet-close-protection';

const ids = { stop: 'DROTN_S_TEST', takeProfit: 'DROTN_T_TEST' };
const prices = { stop: 59000, takeProfit: 62000 };
const protections = [
  { clientOrderId: ids.stop, type: 'STOP_MARKET', status: 'NEW', side: 'SELL', positionSide: 'BOTH', workingType: 'MARK_PRICE', closePosition: true, stopPrice: '59000' },
  { clientOrderId: ids.takeProfit, type: 'TAKE_PROFIT_MARKET', status: 'NEW', side: 'SELL', positionSide: 'BOTH', workingType: 'MARK_PRICE', closePosition: true, stopPrice: '62000' },
];

function assess(overrides: Record<string, unknown> = {}) {
  return assessTestnetCloseProtection({
    phase: 'BEFORE_CLOSE', entrySide: 'BUY', positionAmount: 0.01,
    openOrders: protections, openOrdersAvailable: true,
    clientOrderIds: ids, expectedPrices: prices, ...overrides,
  });
}

test('requires both exact exchange-active protections before allowing a close', () => {
  assert.equal(assess().ok, true);
  assert.equal(assess({ openOrders: [protections[0]] }).ok, false);
  assert.equal(assess({ openOrders: protections.map(row => ({ ...row, workingType: 'CONTRACT_PRICE' })) }).ok, false);
});

test('fails closed when position direction or snapshot is invalid', () => {
  assert.equal(assess({ positionAmount: -0.01 }).ok, false);
  assert.equal(assess({ positionAmount: null }).ok, false);
  assert.equal(assess({ openOrdersAvailable: false }).ok, false);
});

test('requires protections to remain on a partially closed position', () => {
  const result = assess({ phase: 'AFTER_CLOSE', positionAmount: 0.006 });
  assert.equal(result.ok, true);
  assert.equal(result.stopVisible, true);
  assert.equal(result.takeProfitVisible, true);
  assert.equal(assess({ phase: 'AFTER_CLOSE', positionAmount: 0.006, openOrders: [] }).ok, false);
});

test('requires no orphaned certified protections after a full close', () => {
  const flat = assess({ phase: 'AFTER_CLOSE', positionAmount: 0, openOrders: [] });
  assert.equal(flat.ok, true);
  assert.equal(flat.orphanProtectionCount, 0);
  const orphaned = assess({ phase: 'AFTER_CLOSE', positionAmount: 0, openOrders: protections });
  assert.equal(orphaned.ok, false);
  assert.equal(orphaned.orphanProtectionCount, 2);
});

test('supports short position protection with the opposite BUY exit side', () => {
  const shortOrders = protections.map(row => ({ ...row, side: 'BUY' }));
  const result = assess({
    entrySide: 'SELL', positionAmount: -0.01, openOrders: shortOrders,
    expectedPrices: { stop: 61000, takeProfit: 58000 },
    openOrders: shortOrders.map((row, i) => ({ ...row, stopPrice: i === 0 ? '61000' : '58000' })),
  });
  assert.equal(result.ok, true);
  assert.equal(result.stopVisible, true);
  assert.equal(result.takeProfitVisible, true);
});
