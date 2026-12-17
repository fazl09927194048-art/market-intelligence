import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { afterEach, test } from 'node:test';
import adapter, { normalizeToobitSymbol, toobitContractSymbol } from '../lib/exchange/toobit';
import type { ExchangeCredentials } from '../lib/exchange/types';

const credentials: ExchangeCredentials = {
  apiKey: 'toobit-test-key',
  apiSecret: 'toobit-test-secret',
  accountType: 'FUTURES',
  environment: 'LIVE',
};
const originalFetch = globalThis.fetch;

afterEach(() => { globalThis.fetch = originalFetch; });

function mockFetch(handler: (url: URL, init?: RequestInit) => Response | Promise<Response>) {
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) =>
    handler(new URL(String(input)), init)) as typeof fetch;
}
function json(data: unknown) {
  return new Response(JSON.stringify(data), { status: 200, headers: { 'Content-Type': 'application/json' } });
}
function expectedSignature(query: string) {
  return crypto.createHmac('sha256', credentials.apiSecret).update(query).digest('hex');
}

test('normalizes UI symbols to Toobit USDT-M swap symbols without changing contract identity', () => {
  assert.equal(toobitContractSymbol('BTCUSDT'), 'BTC-SWAP-USDT');
  assert.equal(toobitContractSymbol('BTC-SWAP-USDT'), 'BTC-SWAP-USDT');
  assert.equal(normalizeToobitSymbol('BTC-SWAP-USDT'), 'BTCUSDT');
  assert.throws(() => toobitContractSymbol('BTCUSD'), /Invalid Toobit/);
});

test('rejects Spot and Testnet before any network request', async () => {
  let called = false;
  mockFetch(() => { called = true; return json({}); });
  await assert.rejects(adapter.getBalance({ ...credentials, accountType: 'SPOT' }), /USDT-M Futures/);
  await assert.rejects(adapter.getBalance({ ...credentials, environment: 'TESTNET' }), /LIVE read-only/);
  assert.equal(called, false);
});

test('Toobit account connection is explicitly read-only and signs account requests', async () => {
  const calls: URL[] = [];
  let balanceHeaders: Headers | undefined;
  mockFetch((url, init) => {
    calls.push(url);
    if (url.pathname === '/quote/v1/contract/ticker/24hr') return json([{ s: 'BTC-SWAP-USDT', c: '100000' }]);
    balanceHeaders = new Headers(init?.headers);
    return json({ code: 200, data: [{ coin: 'USDT', balance: '100', availableBalance: '90' }] });
  });
  const result = await adapter.testConnection(credentials);
  assert.equal(result.ok, true);
  assert.equal(result.permissions?.accountRead, true);
  assert.equal(result.permissions?.marketData, true);
  assert.equal(result.permissions?.trading, false);
  assert.equal(result.permissions?.withdrawals, false);
  assert.equal(calls.length, 2);
  assert.equal(result.permissions?.raw?.marketDataVerified, true);
  assert.equal(result.permissions?.raw?.accountReadVerified, true);
  assert.equal(balanceHeaders?.get('X-BB-APIKEY'), credentials.apiKey);
  const query = calls[1].search.slice(1);
  const sentSignature = new URLSearchParams(query).get('signature');
  const unsigned = query.replace(/&signature=[^&]+$/, '');
  assert.equal(sentSignature, expectedSignature(unsigned));
  assert.match(unsigned, /category=USDT/);
});

test('maps exchange contract metadata and preserves contract multiplier and native filters', async () => {
  mockFetch(() => json({
    timezone: 'UTC',
    contracts: [{
      symbol: 'BTC-SWAP-USDT',
      status: 'TRADING',
      quoteAsset: 'USDT',
      inverse: false,
      contractMultiplier: '0.001',
      minTradePrecision: '0.1',
      filters: [
        { filterType: 'PRICE_FILTER', minPrice: '0.01', maxPrice: '1000000', tickSize: '0.1' },
        { filterType: 'LOT_SIZE', minQty: '1', maxQty: '100000', stepSize: '1' },
      ],
    }],
  }));
  const markets = await adapter.getMarkets(credentials);
  assert.equal(markets.symbols.length, 1);
  assert.equal(markets.symbols[0].symbol, 'BTCUSDT');
  assert.equal(markets.symbols[0].contractSymbol, 'BTC-SWAP-USDT');
  assert.equal(markets.symbols[0].contractMultiplier, '0.001');
  assert.equal(markets.symbols[0].quantityUnit, 'BASE_ASSET');
  assert.equal(markets.symbols[0].minTradePrecision, '0.1');
  assert.equal(markets.symbols[0].filters[1].filterType, 'LOT_SIZE');
  assert.equal(markets.symbols[0].filters.some((f: any) => f.filterType === 'MARKET_LOT_SIZE'), false);
});

test('normalizes Toobit positions into the shared Futures position shape', async () => {
  mockFetch((url) => {
    if (url.pathname === '/api/v1/exchangeInfo') return json({ contracts: [{ symbol: 'BTC-SWAP-USDT', contractMultiplier: '0.001' }] });
    return json({ code: 200, data: [{
      symbol: 'BTC-SWAP-USDT', side: 'SHORT', position: '3', available: '2',
      avgPrice: '100', markPrice: '110', unrealizedPnL: '-0.03',
    }] });
  });
  const result = await adapter.getPositions(credentials);
  assert.equal(result.exchange, 'toobit');
  assert.equal(result.positions[0].symbol, 'BTCUSDT');
  assert.equal(result.positions[0].positionAmt, -0.003);
  assert.equal(result.positions[0].quantity, 0.003);
  assert.equal(result.positions[0].contractQuantity, 3);
  assert.equal(result.positions[0].contractMultiplier, 0.001);
  assert.equal(result.positions[0].positionSide, 'SHORT');
  assert.equal(result.positions[0].entryPrice, '100');
  assert.equal(result.positions[0].markPrice, '110');
  assert.equal(result.positions[0].unRealizedProfit, '-0.03');
});

test('retrieves paginated V2 user trades and filters fills by the requested order ID', async () => {
  const requests: URL[] = [];
  const firstPage = Array.from({ length: 1000 }, (_, index) => {
    const id = String(1000 - index);
    return {
      id, orderId: id === '500' ? 'target-order' : 'other-order',
      symbol: 'BTC-SWAP-USDT', qty: '2', price: '100',
      commission: '0.01', commissionAsset: 'USDT', realizedPnl: '0',
    };
  });
  mockFetch((url) => {
    requests.push(url);
    if (url.pathname === '/api/v1/exchangeInfo') {
      return json({ contracts: [{ symbol: 'BTC-SWAP-USDT', contractMultiplier: '0.001' }] });
    }
    const cursor = url.searchParams.get('fromId');
    return cursor === '1' ? json({ code: 200, data: [] }) : json({ code: 200, data: firstPage });
  });
  const result = await adapter.getOrderTrades(credentials, 'BTCUSDT', 'target-order');
  assert.equal(requests.length, 3);
  assert.equal(requests[0].pathname, '/api/v1/exchangeInfo');
  assert.equal(requests[1].pathname, '/api/v2/futures/user-trades');
  assert.equal(requests[1].searchParams.get('symbol'), 'BTC-SWAP-USDT');
  assert.equal(requests[2].searchParams.get('fromId'), '1');
  assert.equal(result.complete, true, JSON.stringify(result));
  assert.equal(result.rows.length, 1);
  assert.equal(result.rows[0].id, '500');
  assert.equal(result.rows[0].orderId, 'target-order');
  assert.equal(result.rows[0].contractQty, '2');
  assert.equal(result.rows[0].qty, '0.002');
});

test('fails closed when the shared engine requests Binance-only position mode or live order creation', async () => {
  await assert.rejects(adapter.getPositionMode(credentials), /not represented by the shared Binance/);
  await assert.rejects(adapter.createOrder(credentials, {
    symbol: 'BTCUSDT', side: 'BUY', type: 'MARKET', quantity: 1, clientOrderId: 'dro-no-live-order',
  }), /TOOBIT_LIVE_EXECUTION_DISABLED/);
});


test('normalizes Toobit order status contract quantities before shared lifecycle reconciliation', async () => {
  mockFetch(() => json({ code: 200, data: {
    symbol: 'BTC-SWAP-USDT', side: 'BUY', positionSide: 'LONG',
    orderId: 'order-77', origQty: '10', executedQty: '4', avgPrice: '100',
    contractMultiplier: '0.001', status: 'PARTIALLY_FILLED',
  } }));
  const order = await adapter.getOrderStatus(credentials, 'BTCUSDT', 'order-77');
  assert.equal(order.symbol, 'BTCUSDT');
  assert.equal(order.status, 'PARTIALLY_FILLED');
  assert.equal(order.contractQuantity, 10);
  assert.equal(order.executedContracts, 4);
  assert.equal(order.origQty, '0.01');
  assert.equal(order.executedQty, '0.004');
  assert.equal(order.quantityUnit, 'BASE_ASSET');
});


test('discovers Toobit native plan and fixed TP/SL orders separately without treating either as verified fills', async () => {
  const calls: URL[] = [];
  mockFetch((url) => {
    calls.push(url);
    if (url.pathname === '/api/v1/exchangeInfo') return json({ contracts: [{ symbol: 'BTC-SWAP-USDT', contractMultiplier: '0.001' }] });
    const category = url.searchParams.get('stopCategory');
    if (category === 'STOP') return json({ code: 200, data: [{
      orderId: '910001', clientOrderId: 'dro-plan-1', symbol: 'BTC-SWAP-USDT',
      side: 'SELL', positionSide: 'LONG', type: 'STOP_MARKET', stopPrice: '90000',
      origQty: '3', status: 'ORDER_NEW',
    }] });
    if (category === 'STOP_PROFIT_LOSS') return json({ code: 200, data: [
      { orderId: '910002', clientOrderId: 'dro-sl-1', symbol: 'BTC-SWAP-USDT', side: 'SELL',
        positionSide: 'LONG', type: 'STOP_PROFIT_LOSS_MARKET', stopOrderType: 'STOP_LOSS',
        stopType: 'FIXED_STOP', stopPrice: '91000', origQty: '0', status: 'ORDER_NEW' },
      { orderId: '910003', clientOrderId: 'dro-tp-1', symbol: 'BTC-SWAP-USDT', side: 'SELL',
        positionSide: 'LONG', type: 'STOP_PROFIT_LOSS_MARKET', stopOrderType: 'TAKE_PROFIT',
        stopType: 'FIXED_STOP', stopPrice: '110000', origQty: '3', status: 'ORDER_NEW' },
    ] });
    throw new Error('Unexpected endpoint ' + url.pathname);
  });
  const result = await adapter.getProtectionOrders!(credentials, 'BTCUSDT');
  assert.equal(result.complete, true);
  assert.deepEqual(result.blockers, []);
  assert.equal(result.orders.length, 3);
  const fullPositionStop = result.orders.find((row: any) => row.orderId === '910002');
  const sizedTakeProfit = result.orders.find((row: any) => row.orderId === '910003');
  assert.equal(fullPositionStop.baseQuantity, null);
  assert.equal(fullPositionStop.type, 'STOP_MARKET');
  assert.equal(fullPositionStop.status, 'NEW');
  assert.equal(fullPositionStop.reduceOnly, true);
  assert.equal(fullPositionStop.closePosition, true);
  assert.equal(sizedTakeProfit.baseQuantity, 0.003);
  assert.equal(sizedTakeProfit.type, 'TAKE_PROFIT_MARKET');
  assert.equal(sizedTakeProfit.status, 'NEW');
  assert.equal(sizedTakeProfit.reduceOnly, true);
  assert.equal(sizedTakeProfit.closePosition, false);
  assert.equal(result.orders.find((row: any) => row.orderId === '910001').protectionFamily, 'STOP');
  assert.equal(calls.filter(url => url.pathname === '/api/v2/futures/open-algo-orders').length, 2);
  assert.deepEqual(calls.filter(url => url.pathname === '/api/v2/futures/open-algo-orders').map(url => url.searchParams.get('stopCategory')).sort(), ['STOP', 'STOP_PROFIT_LOSS']);
});


test('preserves Toobit fixed TP/SL limit versus market execution semantics', async () => {
  mockFetch((url) => {
    if (url.pathname === '/api/v1/exchangeInfo') return json({ contracts: [{ symbol: 'BTC-SWAP-USDT', contractMultiplier: '0.001' }] });
    const category = url.searchParams.get('stopCategory');
    if (category === 'STOP') return json({ code: 200, data: [] });
    if (category === 'STOP_PROFIT_LOSS') return json({ code: 200, data: [
      { orderId: '920001', symbol: 'BTC-SWAP-USDT', side: 'SELL', positionSide: 'LONG',
        type: 'STOP_PROFIT_LOSS', stopOrderType: 'STOP_LOSS', origQty: '3', status: 'ORDER_NEW' },
      { orderId: '920002', symbol: 'BTC-SWAP-USDT', side: 'SELL', positionSide: 'LONG',
        type: 'STOP_PROFIT_LOSS', stopOrderType: 'TAKE_PROFIT', origQty: '3', status: 'ORDER_NEW' },
      { orderId: '920003', symbol: 'BTC-SWAP-USDT', side: 'SELL', positionSide: 'LONG',
        type: 'STOP_PROFIT_LOSS_MARKET', stopOrderType: 'STOP_LOSS', origQty: '3', status: 'ORDER_NEW' },
      { orderId: '920004', symbol: 'BTC-SWAP-USDT', side: 'SELL', positionSide: 'LONG',
        type: 'STOP_PROFIT_LOSS_MARKET', stopOrderType: 'TAKE_PROFIT', origQty: '3', status: 'ORDER_NEW' },
    ] });
    throw new Error('Unexpected endpoint ' + url.pathname);
  });
  const result = await adapter.getProtectionOrders!(credentials, 'BTCUSDT');
  const byId = new Map(result.orders.map((row: any) => [row.orderId, row.type]));
  assert.equal(byId.get('920001'), 'STOP_LOSS_LIMIT');
  assert.equal(byId.get('920002'), 'TAKE_PROFIT_LIMIT');
  assert.equal(byId.get('920003'), 'STOP_MARKET');
  assert.equal(byId.get('920004'), 'TAKE_PROFIT_MARKET');
  assert.equal(result.complete, true);
});

test('retries transient Toobit read-only server failures with a strict bounded attempt count', async () => {
  let calls = 0;
  mockFetch(() => {
    calls++;
    return calls < 3
      ? new Response(JSON.stringify({ msg: 'temporary unavailable' }), { status: 503 })
      : json({ code: 200, data: [{ coin: 'USDT', balance: '10' }] });
  });
  const result = await adapter.getBalance(credentials);
  assert.equal(calls, 3);
  assert.equal(Array.isArray(result), true);
});

test('does not retry Toobit rate limits without a safe exchange reset window', async () => {
  let calls = 0;
  mockFetch(() => {
    calls++;
    return new Response(JSON.stringify({ code: -1003, msg: 'TOO_MANY_REQUESTS' }), {
      status: 429,
      headers: { 'X-Api-Limit-Reset-Timestamp': String(Date.now() + 30000) },
    });
  });
  await assert.rejects(adapter.getBalance(credentials), /TOOBIT_RATE_LIMITED/);
  assert.equal(calls, 1);
});

test('does not claim public market-data access when the ticker probe is empty', async () => {
  mockFetch((url) => url.pathname === '/quote/v1/contract/ticker/24hr'
    ? json([])
    : json({ code: 200, data: [{ coin: 'USDT', balance: '10' }] }));
  const result = await adapter.testConnection(credentials);
  assert.equal(result.ok, false);
  assert.match(result.message, /market-data probe returned no ticker/);
});


test('reconciles a triggered Toobit protection order through execution fill and explicit remaining position', async () => {
  const calls: string[] = [];
  mockFetch((url) => {
    calls.push(url.pathname);
    if (url.pathname === '/api/v2/futures/algo-order') return json({ code: 200, data: {
      orderId: '9001', symbol: 'BTC-SWAP-USDT', side: 'SELL', positionSide: 'LONG',
      type: 'STOP_MARKET', status: 'ORDER_FILLED', origQty: '10',
    } });
    if (url.pathname === '/api/v1/futures/order') return json({ code: 200, data: { executedOrderId: '9002' } });
    if (url.pathname === '/api/v2/futures/order') return json({ code: 200, data: {
      orderId: '9002', symbol: 'BTC-SWAP-USDT', side: 'SELL', positionSide: 'LONG',
      type: 'MARKET', status: 'PARTIALLY_FILLED', origQty: '10', executedQty: '4',
      avgPrice: '90000', contractMultiplier: '0.001',
    } });
    if (url.pathname === '/api/v1/futures/positions') return json({ code: 200, data: [{
      symbol: 'BTC-SWAP-USDT', side: 'LONG', position: '6', available: '6', avgPrice: '95000',
    }] });
    if (url.pathname === '/api/v1/exchangeInfo') return json({ contracts: [{
      symbol: 'BTC-SWAP-USDT', contractMultiplier: '0.001',
    }] });
    if (url.pathname === '/api/v2/futures/user-trades') return json({ code: 200, data: [{
      id: '7001', orderId: '9002', qty: '4', symbol: 'BTC-SWAP-USDT',
      price: '90000', commission: '0', commissionAsset: 'USDT', realizedPnl: '0',
    }] });
    throw new Error('Unexpected endpoint ' + url.pathname);
  });

  const result = await adapter.getProtectionOrderLifecycle!(credentials, 'BTCUSDT', '9001');
  assert.equal(result.complete, true);
  assert.equal(result.state, 'TRIGGERED_EXECUTION_RECONCILED');
  assert.equal(result.algoOrder.status, 'ORDER_FILLED');
  assert.equal(result.executionOrder.orderId, '9002');
  assert.equal(result.executionOrder.executedContracts, 4);
  assert.equal(result.positionSnapshot.contractQuantity, 6);
  assert.equal(result.fills.rows.length, 1);
  assert.ok(calls.includes('/api/v1/futures/order'));
  assert.ok(calls.includes('/api/v2/futures/order'));
});

test('does not infer an execution order when a triggered Toobit algo response has zero executedOrderId', async () => {
  const calls: string[] = [];
  mockFetch((url) => {
    calls.push(url.pathname);
    if (url.pathname === '/api/v2/futures/algo-order') return json({ code: 200, data: {
      orderId: '9101', symbol: 'BTC-SWAP-USDT', side: 'SELL', positionSide: 'LONG',
      type: 'STOP_MARKET', status: 'ORDER_FILLED', origQty: '2',
    } });
    if (url.pathname === '/api/v1/futures/order') return json({ code: 200, data: { executedOrderId: '0' } });
    throw new Error('Unexpected endpoint ' + url.pathname);
  });

  const result = await adapter.getProtectionOrderLifecycle!(credentials, 'BTCUSDT', '9101');
  assert.equal(result.complete, false);
  assert.equal(result.state, 'RECONCILIATION_REQUIRED');
  assert.ok(result.blockers.some((item: string) => item.includes('nonzero executedOrderId')));
  assert.equal(calls.includes('/api/v2/futures/order'), false);
});

test('does not treat a missing Toobit position row as proof of a flat position after trigger', async () => {
  mockFetch((url) => {
    if (url.pathname === '/api/v2/futures/algo-order') return json({ code: 200, data: {
      orderId: '9201', symbol: 'BTC-SWAP-USDT', side: 'SELL', positionSide: 'LONG',
      type: 'STOP_MARKET', status: 'ORDER_FILLED', origQty: '2',
    } });
    if (url.pathname === '/api/v1/futures/order') return json({ code: 200, data: { executedOrderId: '9202' } });
    if (url.pathname === '/api/v2/futures/order') return json({ code: 200, data: {
      orderId: '9202', symbol: 'BTC-SWAP-USDT', side: 'SELL', positionSide: 'LONG',
      type: 'MARKET', status: 'FILLED', origQty: '2', executedQty: '2',
      avgPrice: '90000', contractMultiplier: '0.001',
    } });
    if (url.pathname === '/api/v1/futures/positions') return json({ code: 200, data: [] });
    if (url.pathname === '/api/v1/exchangeInfo') return json({ contracts: [{
      symbol: 'BTC-SWAP-USDT', contractMultiplier: '0.001',
    }] });
    if (url.pathname === '/api/v2/futures/user-trades') return json({ code: 200, data: [{
      id: '8001', orderId: '9202', qty: '2', symbol: 'BTC-SWAP-USDT',
      price: '90000', commission: '0', commissionAsset: 'USDT', realizedPnl: '0',
    }] });
    throw new Error('Unexpected endpoint ' + url.pathname);
  });

  const result = await adapter.getProtectionOrderLifecycle!(credentials, 'BTCUSDT', '9201');
  assert.equal(result.complete, false);
  assert.equal(result.state, 'RECONCILIATION_REQUIRED');
  assert.ok(result.blockers.some((item: string) => item.includes('No explicit matching Toobit position row')));
});


for (const scenario of [
  {
    name: 'does not default a missing triggered execution quantity to zero',
    execution: { orderId: '9302', symbol: 'BTC-SWAP-USDT', side: 'SELL', positionSide: 'LONG',
      type: 'MARKET', status: 'FILLED', origQty: '2', avgPrice: '90000', contractMultiplier: '0.001' },
    expected: /quantity is missing or malformed/,
  },
  {
    name: 'rejects unknown triggered execution-order statuses',
    execution: { orderId: '9402', symbol: 'BTC-SWAP-USDT', side: 'SELL', positionSide: 'LONG',
      type: 'MARKET', status: 'MYSTERY_STATE', origQty: '2', executedQty: '0',
      avgPrice: '90000', contractMultiplier: '0.001' },
    expected: /unknown regular execution-order status/,
  },
]) {
  test(scenario.name, async () => {
    mockFetch((url) => {
      if (url.pathname === '/api/v2/futures/algo-order') return json({ code: 200, data: {
        orderId: scenario.execution.orderId === '9302' ? '9301' : '9401',
        symbol: 'BTC-SWAP-USDT', side: 'SELL', positionSide: 'LONG',
        type: 'STOP_MARKET', status: 'ORDER_FILLED', origQty: '2',
      } });
      if (url.pathname === '/api/v1/futures/order') return json({ code: 200, data: {
        executedOrderId: scenario.execution.orderId,
      } });
      if (url.pathname === '/api/v2/futures/order') return json({ code: 200, data: scenario.execution });
      if (url.pathname === '/api/v1/exchangeInfo') return json({ contracts: [{
        symbol: 'BTC-SWAP-USDT', contractMultiplier: '0.001',
      }] });
      throw new Error('Unexpected endpoint ' + url.pathname);
    });
    const algoId = scenario.execution.orderId === '9302' ? '9301' : '9401';
    const result = await adapter.getProtectionOrderLifecycle!(credentials, 'BTCUSDT', algoId);
    assert.equal(result.complete, false);
    assert.equal(result.state, 'RECONCILIATION_REQUIRED');
    assert.ok(result.blockers.some((item: string) => scenario.expected.test(item)));
  });
}

test('rejects a matching Toobit position row whose raw contract quantity is missing', async () => {
  mockFetch((url) => {
    if (url.pathname === '/api/v2/futures/algo-order') return json({ code: 200, data: {
      orderId: '9501', symbol: 'BTC-SWAP-USDT', side: 'SELL', positionSide: 'LONG',
      type: 'STOP_MARKET', status: 'ORDER_FILLED', origQty: '2',
    } });
    if (url.pathname === '/api/v1/futures/order') return json({ code: 200, data: { executedOrderId: '9502' } });
    if (url.pathname === '/api/v2/futures/order') return json({ code: 200, data: {
      orderId: '9502', symbol: 'BTC-SWAP-USDT', side: 'SELL', positionSide: 'LONG',
      type: 'MARKET', status: 'FILLED', origQty: '2', executedQty: '0',
      avgPrice: '90000', contractMultiplier: '0.001',
    } });
    if (url.pathname === '/api/v1/futures/positions') return json({ code: 200, data: [{
      symbol: 'BTC-SWAP-USDT', side: 'LONG', position: null, available: '0', avgPrice: '95000',
    }] });
    if (url.pathname === '/api/v1/exchangeInfo') return json({ contracts: [{
      symbol: 'BTC-SWAP-USDT', contractMultiplier: '0.001',
    }] });
    throw new Error('Unexpected endpoint ' + url.pathname);
  });
  const result = await adapter.getProtectionOrderLifecycle!(credentials, 'BTCUSDT', '9501');
  assert.equal(result.complete, false);
  assert.equal(result.state, 'RECONCILIATION_REQUIRED');
  assert.ok(result.blockers.some((item: string) => item.includes('valid numeric quantity')));
});
