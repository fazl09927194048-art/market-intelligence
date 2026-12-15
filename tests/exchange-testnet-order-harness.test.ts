import test from 'node:test';
import assert from 'node:assert/strict';
import { runTestnetOrderHarness, type TestnetHarnessAdapter, type TestnetHarnessInput } from '../lib/exchange/testnet-order-harness';
import { validateFuturesTriggerPrice } from '../lib/exchange/order-filters';

const market = { filters: [
  { filterType: 'PRICE_FILTER', minPrice: '0.1', maxPrice: '1000000', tickSize: '0.1' },
  { filterType: 'LOT_SIZE', minQty: '0.001', maxQty: '100', stepSize: '0.001' },
  { filterType: 'MARKET_LOT_SIZE', minQty: '0.001', maxQty: '50', stepSize: '0.001' },
  { filterType: 'MIN_NOTIONAL', notional: '5' },
] };

function input(overrides: Partial<TestnetHarnessInput> = {}): TestnetHarnessInput {
  return {
    environment: 'TESTNET', accountType: 'FUTURES', preflightReady: true,
    positionMode: 'ONE_WAY', idempotencyKey: 'cert-run-00000001',
    symbol: 'BTCUSDT', side: 'BUY', entryType: 'MARKET', quantity: 0.01,
    referencePrice: 60000, stopPrice: 59000, takeProfitPrice: 62000, market,
    ...overrides,
  };
}

function harnessAdapter(entryStatus = 'FILLED', executedQty = '0.01') {
  const submitted: Array<Record<string, unknown>> = [];
  let canceled = false;
  const adapter: TestnetHarnessAdapter = {
    async createOrder(params) {
      submitted.push(params);
      if (params.clientOrderId === submitted[0]?.clientOrderId) {
        return { orderId: 101, clientOrderId: params.clientOrderId, status: entryStatus, executedQty, avgPrice: '60000' };
      }
      return { orderId: 200 + submitted.length, clientOrderId: params.clientOrderId, status: 'NEW' };
    },
    async getOrderStatus(_symbol, _orderId, clientOrderId) {
      if (clientOrderId === submitted[0]?.clientOrderId) {
        return { orderId: 101, clientOrderId, status: canceled ? 'CANCELED' : entryStatus, executedQty, avgPrice: '60000' };
      }
      throw new Error('unexpected status lookup');
    },
    async getOpenOrders() {
      return submitted.slice(1).map((order, index) => ({
        orderId: 201 + index, clientOrderId: order.clientOrderId,
        type: order.type, status: 'NEW', side: 'SELL', positionSide: 'BOTH', closePosition: true,\n        workingType: order.workingType, stopPrice: order.stopPrice,
      }));
    },
    async getFills(_symbol, orderId) {
      assert.equal(orderId, '101');
      const qty = Number(executedQty);
      return qty > 0 ? [{ id: 'fill-1', qty: String(qty), price: '60000', quoteQty: String(qty * 60000), commission: '0.00001', commissionAsset: 'BNB', realizedPnl: '0' }] : [];
    },
    async cancelOrder() { canceled = true; return { ok: true }; },
  };
  return { adapter, submitted };
}

test('rejects LIVE and Spot before reserving idempotency or submitting orders', async () => {
  const mock = harnessAdapter();
  let reserved = false;
  await assert.rejects(() => runTestnetOrderHarness(input({ environment: 'LIVE' }), {
    adapter: mock.adapter, reserveIdempotency: async () => { reserved = true; return true; }, persist: async () => {},
  }), /rejects every non-TESTNET/);
  await assert.rejects(() => runTestnetOrderHarness(input({ accountType: 'SPOT' }), {
    adapter: mock.adapter, reserveIdempotency: async () => true, persist: async () => {},
  }), /Futures only/);
  assert.equal(reserved, false);
  assert.equal(mock.submitted.length, 0);
});

test('submits a Testnet entry and verifies both exchange-active protections', async () => {
  const mock = harnessAdapter();
  const events: string[] = [];
  const result = await runTestnetOrderHarness(input(), {
    adapter: mock.adapter,
    reserveIdempotency: async () => true,
    persist: async event => { events.push(event.state); },
  });
  assert.equal(result.state, 'PROTECTED');
  assert.equal(result.executedQuantity, 0.01);
  assert.equal(result.fillAccounting?.complete, true);
  assert.equal(result.fillAccounting?.averagePrice, 60000);
  assert.equal(result.fillAccounting?.commissionsByAsset.BNB, 0.00001);
  assert.equal(mock.submitted.length, 3);
  assert.equal(mock.submitted[1].type, 'STOP_MARKET');
  assert.equal(mock.submitted[2].type, 'TAKE_PROFIT_MARKET');
  assert.equal(mock.submitted[1].closePosition, true);
  assert.equal(mock.submitted[1].workingType, 'MARK_PRICE');
  assert.equal(mock.submitted[1].stopPrice, 59000);
  assert.equal(mock.submitted[2].stopPrice, 62000);
  assert.equal(events.includes('PROTECTED'), true);
});

test('cancels the unfilled entry remainder before protecting the actual partial fill', async () => {
  const mock = harnessAdapter('PARTIALLY_FILLED', '0.004');
  const result = await runTestnetOrderHarness(input(), {
    adapter: mock.adapter, reserveIdempotency: async () => true, persist: async () => {},
  });
  assert.equal(result.state, 'PROTECTED');
  assert.equal(result.executedQuantity, 0.004);
  assert.equal(result.fillAccounting?.complete, true);
  assert.equal(result.fillAccounting?.executedQuantity, 0.004);
  assert.equal(mock.submitted.length, 3);
});

test('duplicate idempotency key never submits another exchange order', async () => {
  const mock = harnessAdapter();
  const result = await runTestnetOrderHarness(input(), {
    adapter: mock.adapter, reserveIdempotency: async () => false, persist: async () => {},
  });
  assert.equal(result.state, 'DUPLICATE_REQUEST');
  assert.equal(mock.submitted.length, 0);
});

test('ambiguous entry submission is marked for reconciliation and is not retried', async () => {
  let creates = 0;
  const adapter: TestnetHarnessAdapter = {
    async createOrder() { creates++; throw new Error('network timeout'); },
    async getOrderStatus() { throw new Error('not found yet'); },
    async getOpenOrders() { return []; },
    async cancelOrder() { return {}; },
  };
  const result = await runTestnetOrderHarness(input(), {
    adapter, reserveIdempotency: async () => true, persist: async () => {},
  });
  assert.equal(result.state, 'RECONCILIATION_REQUIRED');
  assert.equal(creates, 1);
});

test('rejects invalid preflight, hedge mode and reversed protection prices', async () => {
  const mock = harnessAdapter();
  const deps = { adapter: mock.adapter, reserveIdempotency: async () => true, persist: async () => {} };
  await assert.rejects(() => runTestnetOrderHarness(input({ preflightReady: false }), deps), /preflight must pass/);
  await assert.rejects(() => runTestnetOrderHarness(input({ positionMode: 'HEDGE' }), deps), /ONE_WAY/);
  await assert.rejects(() => runTestnetOrderHarness(input({ stopPrice: 61000, takeProfitPrice: 62000 }), deps), /correct sides/);
  assert.equal(mock.submitted.length, 0);
});


test('rejects protective trigger prices that do not align to exchange tick size', () => {
  const result = validateFuturesTriggerPrice(market, 59000.05);
  assert.equal(result.valid, false);
  assert.ok(result.blockers.some(reason => reason.includes('tick size')));
});

test('does not claim protection when the actual fill average crosses a configured level', async () => {
  const mock = harnessAdapter('FILLED', '0.01');
  const adapter: TestnetHarnessAdapter = {
    ...mock.adapter,
    async createOrder(params) {
      if (params.type === 'MARKET') {
        mock.submitted.push(params);
        return { orderId: 101, clientOrderId: params.clientOrderId, status: 'FILLED', executedQty: '0.01', avgPrice: '58000' };
      }
      mock.submitted.push(params);
      return { orderId: 200 + mock.submitted.length, clientOrderId: params.clientOrderId, status: 'NEW' };
    },
  };
  const result = await runTestnetOrderHarness(input(), {
    adapter, reserveIdempotency: async () => true, persist: async () => {},
  });
  assert.equal(result.state, 'UNPROTECTED_POSITION');
  assert.equal(mock.submitted.length, 1);
});


test('records a no-fill entry without attempting protection', async () => {
  const mock = harnessAdapter('CANCELED', '0');
  const result = await runTestnetOrderHarness(input(), {
    adapter: mock.adapter, reserveIdempotency: async () => true, persist: async () => {},
  });
  assert.equal(result.state, 'ENTRY_NO_FILL');
  assert.equal(mock.submitted.length, 1);
});

test('fails closed when exchange open orders do not confirm both protections', async () => {
  const mock = harnessAdapter();
  const adapter: TestnetHarnessAdapter = { ...mock.adapter, async getOpenOrders() { return []; } };
  const result = await runTestnetOrderHarness(input(), {
    adapter, reserveIdempotency: async () => true, persist: async () => {},
  });
  assert.equal(result.state, 'UNPROTECTED_POSITION');
});

test('does not verify a protection with the wrong side or position side', async () => {
  const mock = harnessAdapter();
  const adapter: TestnetHarnessAdapter = {
    ...mock.adapter,
    async getOpenOrders() {
      return [
        { clientOrderId: mock.submitted[1]?.clientOrderId, type: 'STOP_MARKET', status: 'NEW', side: 'BUY', positionSide: 'BOTH', closePosition: true },
        { clientOrderId: mock.submitted[2]?.clientOrderId, type: 'TAKE_PROFIT_MARKET', status: 'NEW', side: 'SELL', positionSide: 'LONG', closePosition: true },
      ];
    },
  };
  const result = await runTestnetOrderHarness(input(), {
    adapter, reserveIdempotency: async () => true, persist: async () => {},
  });
  assert.equal(result.state, 'UNPROTECTED_POSITION');
});

test('requires a verified average fill price before placing protection', async () => {
  const mock = harnessAdapter();
  const adapter: TestnetHarnessAdapter = {
    ...mock.adapter,
    async createOrder(params) {
      mock.submitted.push(params);
      if (params.type === 'MARKET') return { orderId: 101, clientOrderId: params.clientOrderId, status: 'FILLED', executedQty: '0.01', avgPrice: '0' };
      return { orderId: 200 + mock.submitted.length, clientOrderId: params.clientOrderId, status: 'NEW' };
    },
  };
  const result = await runTestnetOrderHarness(input(), {
    adapter, reserveIdempotency: async () => true, persist: async () => {},
  });
  assert.equal(result.state, 'RECONCILIATION_REQUIRED');
  assert.equal(mock.submitted.length, 1);
});

test('does not claim protection when exchange trigger price or working type differs', async () => {
  const mock = harnessAdapter();
  const adapter: TestnetHarnessAdapter = {
    ...mock.adapter,
    async getOpenOrders() {
      return [
        { clientOrderId: mock.submitted[1]?.clientOrderId, type: 'STOP_MARKET', status: 'NEW', side: 'SELL', positionSide: 'BOTH', closePosition: true, workingType: 'MARK_PRICE', stopPrice: '58000' },
        { clientOrderId: mock.submitted[2]?.clientOrderId, type: 'TAKE_PROFIT_MARKET', status: 'NEW', side: 'SELL', positionSide: 'BOTH', closePosition: true, workingType: 'CONTRACT_PRICE', stopPrice: '62000' },
      ];
    },
  };
  const result = await runTestnetOrderHarness(input(), {
    adapter, reserveIdempotency: async () => true, persist: async () => {},
  });
  assert.equal(result.state, 'UNPROTECTED_POSITION');
});
