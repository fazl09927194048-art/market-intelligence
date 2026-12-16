import test from 'node:test';
import assert from 'node:assert/strict';
import { aggregateBinanceFills, matchesBinanceOrderExecution, aggregateExecutionFills, matchesExecutionFillTotals, resolveReportedAverageFillPrice } from '../lib/exchange/fill-accounting';
import { fetchAllBinanceOrderFills } from '../lib/exchange/fill-pagination';

test('aggregates execution quantity, weighted average, realized PnL and commissions by asset', () => {
  const result = aggregateBinanceFills([
    { id: 1, qty: '0.2', price: '100', quoteQty: '20', commission: '0.01', commissionAsset: 'USDT', realizedPnl: '0' },
    { id: 2, qty: '0.3', price: '110', quoteQty: '33', commission: '0.00001', commissionAsset: 'BNB', realizedPnl: '1.5' },
  ]);
  assert.equal(result.complete, true);
  assert.equal(result.fillCount, 2);
  assert.equal(result.executedQuantity, 0.5);
  assert.equal(result.quoteQuantity, 53);
  assert.equal(result.averagePrice, 106);
  assert.equal(result.realizedPnl, 1.5);
  assert.deepEqual(result.commissionsByAsset, { USDT: 0.01, BNB: 0.00001 });
});

test('does not combine different commission assets into a fake quote-currency fee', () => {
  const result = aggregateBinanceFills([
    { id: 1, qty: '1', price: '10', commission: '0.1', commissionAsset: 'BNB' },
    { id: 2, qty: '1', price: '11', commission: '0.2', commissionAsset: 'USDT' },
  ]);
  assert.equal(result.complete, true);
  assert.equal(Object.keys(result.commissionsByAsset).length, 2);
  assert.equal('totalFee' in result, false);
});

test('marks malformed, duplicate and empty fills incomplete', () => {
  const malformed = aggregateBinanceFills([{ id: 1, qty: '-1', price: '2', commission: '0', commissionAsset: 'USDT' }]);
  assert.equal(malformed.complete, false);
  assert.equal(malformed.fillCount, 0);
  const duplicate = aggregateBinanceFills([
    { id: 1, qty: '1', price: '2', commission: '0', commissionAsset: 'USDT' },
    { id: 1, qty: '1', price: '2', commission: '0', commissionAsset: 'USDT' },
  ]);
  assert.equal(duplicate.complete, false);
  assert.equal(aggregateBinanceFills([]).complete, false);
});

test('does not mark a full page complete because older fills may be truncated', () => {
  const rows = Array.from({ length: 1000 }, (_, id) => ({
    id, qty: '1', price: '2', commission: '0', commissionAsset: 'USDT',
  }));
  const result = aggregateBinanceFills(rows);
  assert.equal(result.complete, false);
  assert.ok(result.blockers.some(reason => reason.includes('pagination')));
});

test('aggregates all pages when Binance pagination is explicitly complete', async () => {
  const calls: Array<number | undefined> = [];
  const page = async (fromId: number | undefined, limit: number) => {
    calls.push(fromId);
    assert.equal(limit, 2);
    if (fromId === undefined) return [
      { id: 10, qty: '1', price: '2', commission: '0.01', commissionAsset: 'USDT' },
      { id: 11, qty: '1', price: '3', commission: '0.01', commissionAsset: 'USDT' },
    ];
    if (fromId === 12) return [
      { id: 12, qty: '2', price: '4', commission: '0.02', commissionAsset: 'BNB' },
    ];
    throw new Error('Unexpected cursor');
  };
  const paged = await fetchAllBinanceOrderFills(page, { pageLimit: 2, maxPages: 4 });
  assert.equal(paged.complete, true);
  assert.equal(paged.pagesFetched, 2);
  assert.deepEqual(calls, [undefined, 12]);
  const result = aggregateBinanceFills(paged);
  assert.equal(result.complete, true);
  assert.equal(result.fillCount, 3);
  assert.equal(result.executedQuantity, 4);
  assert.equal(result.quoteQuantity, 13);
  assert.equal(result.averagePrice, 3.25);
  assert.deepEqual(result.commissionsByAsset, { USDT: 0.02, BNB: 0.02 });
});

test('keeps paginated fills incomplete when a later page fails', async () => {
  const paged = await fetchAllBinanceOrderFills(async (fromId) => {
    if (fromId === undefined) return [
      { id: 1, qty: '1', price: '2', commission: '0', commissionAsset: 'USDT' },
      { id: 2, qty: '1', price: '2', commission: '0', commissionAsset: 'USDT' },
    ];
    throw new Error('network interrupted');
  }, { pageLimit: 2, maxPages: 4 });
  assert.equal(paged.complete, false);
  assert.equal(paged.rows.length, 2);
  assert.ok(paged.blockers.some(reason => reason.includes('could not be retrieved')));
  assert.equal(aggregateBinanceFills(paged).complete, false);
});

test('stops pagination at its configured page cap rather than claiming completeness', async () => {
  const paged = await fetchAllBinanceOrderFills(async (fromId) => {
    const start = fromId ?? 0;
    return [
      { id: start, qty: '1', price: '2', commission: '0', commissionAsset: 'USDT' },
      { id: start + 1, qty: '1', price: '2', commission: '0', commissionAsset: 'USDT' },
    ];
  }, { pageLimit: 2, maxPages: 2 });
  assert.equal(paged.complete, false);
  assert.equal(paged.pagesFetched, 2);
  assert.ok(paged.blockers.some(reason => reason.includes('Maximum fill pagination')));
  assert.equal(aggregateBinanceFills(paged).complete, false);
});

test('rejects repeated trade ids across pages', async () => {
  const paged = await fetchAllBinanceOrderFills(async (fromId) => fromId === undefined
    ? [
      { id: 5, qty: '1', price: '2', commission: '0', commissionAsset: 'USDT' },
      { id: 6, qty: '1', price: '2', commission: '0', commissionAsset: 'USDT' },
    ]
    : [
      { id: 6, qty: '1', price: '2', commission: '0', commissionAsset: 'USDT' },
      { id: 7, qty: '1', price: '2', commission: '0', commissionAsset: 'USDT' },
    ], { pageLimit: 2, maxPages: 4 });
  assert.equal(paged.complete, false);
  assert.ok(paged.blockers.some(reason => reason.includes('repeated') || reason.includes('strictly increasing')));
});

test('rejects descending trade ids inside one Binance page', async () => {
  const paged = await fetchAllBinanceOrderFills(async () => [
    { id: 8, qty: '1', price: '2', commission: '0', commissionAsset: 'USDT' },
    { id: 7, qty: '1', price: '2', commission: '0', commissionAsset: 'USDT' },
  ], { pageLimit: 3, maxPages: 2 });
  assert.equal(paged.complete, false);
  assert.ok(paged.blockers.some(reason => reason.includes('strictly increasing')));
});

test('order execution is reconciled only when complete fill quantity and weighted price match', () => {
  const complete = aggregateBinanceFills([
    { id: 1, qty: '0.4', price: '100', quoteQty: '40', commission: '0.01', commissionAsset: 'USDT', realizedPnl: '0' },
    { id: 2, qty: '0.6', price: '110', quoteQty: '66', commission: '0.01', commissionAsset: 'USDT', realizedPnl: '1' },
  ]);
  assert.equal(matchesBinanceOrderExecution(complete, 1, 106), true);
  assert.equal(matchesBinanceOrderExecution(complete, 1.01, 106), false);
  assert.equal(matchesBinanceOrderExecution(complete, 1, 107), false);
  const incomplete = { ...complete, complete: false };
  assert.equal(matchesBinanceOrderExecution(incomplete, 1, 106), false);
  assert.equal(matchesBinanceOrderExecution(complete, null, 106), false);
});


test('exchange-neutral fill reconciliation validates complete weighted execution totals', () => {
  const fills = aggregateExecutionFills({ complete: true, rows: [
    { id: 'a', orderId: '10', qty: '0.4', price: '100' },
    { id: 'b', orderId: '10', qty: '0.6', price: '110' },
  ] });
  assert.equal(fills.complete, true);
  assert.equal(fills.executedQuantity, 1);
  assert.equal(fills.averagePrice, 106);
  assert.equal(matchesExecutionFillTotals(fills, 1, 106), true);
  assert.equal(matchesExecutionFillTotals(fills, 1.01, 106), false);
  assert.equal(matchesExecutionFillTotals(fills, 1, 107), false);
});

test('exchange-neutral reconciliation fails closed for incomplete, empty, duplicate or malformed fills', () => {
  assert.equal(aggregateExecutionFills({ complete: false, rows: [{ id: 'a', qty: '1', price: '10' }] }).complete, false);
  assert.equal(aggregateExecutionFills({ complete: true, rows: [] }).complete, false);
  assert.equal(aggregateExecutionFills({ complete: true, rows: [
    { id: 'a', qty: '1', price: '10' }, { id: 'a', qty: '1', price: '10' },
  ] }).complete, false);
  assert.equal(aggregateExecutionFills({ complete: true, rows: [
    { id: 'a', qty: '-1', price: '10' },
  ] }).complete, false);
  assert.equal(matchesExecutionFillTotals(aggregateExecutionFills({ complete: true, rows: [] }), 1, 10), false);
});

test('exchange-neutral fill reconciliation accepts normalized Toobit base-asset quantities', () => {
  const fills = aggregateExecutionFills({ complete: true, rows: [
    { id: '9001', orderId: '77', qty: '0.25', price: '40000', contractQty: '25', contractMultiplier: '0.01' },
    { id: '9002', orderId: '77', qty: '0.25', price: '40400', contractQty: '25', contractMultiplier: '0.01' },
  ] });
  assert.equal(fills.complete, true);
  assert.equal(fills.executedQuantity, 0.5);
  assert.equal(fills.averagePrice, 40200);
  assert.equal(matchesExecutionFillTotals(fills, 0.5, 40200), true);
});


test('does not substitute a limit/order price for a missing average execution price', () => {
  assert.equal(resolveReportedAverageFillPrice({ price: '42000', avgPrice: '0' }, 0.5), null);
  assert.equal(resolveReportedAverageFillPrice({ price: '42000' }, 0.5), null);
  assert.equal(resolveReportedAverageFillPrice({ avgPrice: '42100', price: '42000' }, 0.5), 42100);
  assert.equal(resolveReportedAverageFillPrice({ cumQuote: '21050' }, 0.5), 42100);
});

test('rejects average fill price resolution when cumulative quote or execution quantity is invalid', () => {
  assert.equal(resolveReportedAverageFillPrice({ cumQuote: '0', price: '42000' }, 0.5), null);
  assert.equal(resolveReportedAverageFillPrice({ cumQuote: '21050' }, 0), null);
});
