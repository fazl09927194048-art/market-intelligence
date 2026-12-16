import test from 'node:test';
import assert from 'node:assert/strict';
import adapter from '../lib/exchange/toobit';

const credentials = {
  apiKey: 'test-key',
  apiSecret: 'test-secret',
  environment: 'LIVE' as const,
  accountType: 'FUTURES' as const,
};

function order(orderId: string) {
  return {
    orderId,
    symbol: 'BTC-SWAP-USDT',
    side: 'BUY',
    positionSide: 'LONG',
    contractMultiplier: '0.001',
    origQty: '1',
    executedQty: '0',
    status: 'NEW',
  };
}

function jsonResponse(data: unknown) {
  return new Response(JSON.stringify({ code: 200, msg: 'success', data }), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  });
}

test('paginates all Toobit open orders and advances from the smallest orderId', async () => {
  const originalFetch = globalThis.fetch;
  const requestedCursors: string[] = [];
  // Model newest-to-oldest ordering and continue from the smallest ID in the page.
  const firstPage = Array.from({ length: 1000 }, (_, i) => order(String(2000 - i)));
  const secondPage = [order('1000')];
  try {
    (globalThis as any).fetch = async (input: string | URL | Request) => {
      const url = new URL(String(input));
      requestedCursors.push(url.searchParams.get('orderId') || '');
      return jsonResponse(requestedCursors.length === 1 ? firstPage : secondPage);
    };
    const result = await adapter.getOpenOrders(credentials);
    assert.equal(result.length, 1001);
    assert.deepEqual(requestedCursors, ['', '1001']);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('blocks open-order reconciliation when a row has no orderId', async () => {
  const originalFetch = globalThis.fetch;
  try {
    (globalThis as any).fetch = async () => jsonResponse([{ ...order(''), orderId: undefined }]);
    await assert.rejects(
      () => adapter.getOpenOrders(credentials),
      /TOOBIT_OPEN_ORDERS_INVALID_ID/,
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('blocks open-order pagination when order IDs are not descending', async () => {
  const originalFetch = globalThis.fetch;
  try {
    (globalThis as any).fetch = async () => jsonResponse([order('100'), order('101')]);
    await assert.rejects(
      () => adapter.getOpenOrders(credentials),
      /TOOBIT_OPEN_ORDERS_ORDER_UNVERIFIED/,
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

function trade(id: string, orderId = 'other-order', qty = '1') {
  return { id, orderId, qty, symbol: 'BTC-SWAP-USDT', price: '50000', commission: '0', commissionAsset: 'USDT', realizedPnl: '0' };
}

test('paginates Toobit fills across pages and multiplies contract quantity exactly', async () => {
  const originalFetch = globalThis.fetch;
  const requestedCursors: string[] = [];
  const firstPage = Array.from({ length: 1000 }, (_, i) => trade(String(2000 - i)));
  const secondPage = [trade('1000'), trade('999', 'target-order', '123456789.12345678')];
  try {
    (globalThis as any).fetch = async (input: string | URL | Request) => {
      const url = new URL(String(input));
      if (url.pathname === '/api/v1/exchangeInfo') {
        return jsonResponse({ contracts: [{ symbol: 'BTC-SWAP-USDT', contractMultiplier: '0.000001' }] });
      }
      requestedCursors.push(url.searchParams.get('fromId') || '');
      return jsonResponse(requestedCursors.length === 1 ? firstPage : secondPage);
    };
    const result = await adapter.getOrderTrades(credentials, 'BTCUSDT', 'target-order');
    assert.equal(result.complete, true);
    assert.deepEqual(requestedCursors, ['', '1001']);
    assert.equal(result.rows.length, 1);
    assert.equal(result.rows[0].qty, '123.45678912345678');
    assert.equal(result.rows[0].contractQty, '123456789.12345678');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('blocks Toobit fill pagination when the next page is not below the prior cursor', async () => {
  const originalFetch = globalThis.fetch;
  const requestedCursors: string[] = [];
  const firstPage = Array.from({ length: 1000 }, (_, i) => trade(String(2000 - i)));
  const secondPage = [trade('1002'), trade('1000', 'target-order', '1')];
  try {
    (globalThis as any).fetch = async (input: string | URL | Request) => {
      const url = new URL(String(input));
      if (url.pathname === '/api/v1/exchangeInfo') {
        return jsonResponse({ contracts: [{ symbol: 'BTC-SWAP-USDT', contractMultiplier: '0.001' }] });
      }
      requestedCursors.push(url.searchParams.get('fromId') || '');
      return jsonResponse(requestedCursors.length === 1 ? firstPage : secondPage);
    };
    const result = await adapter.getOrderTrades(credentials, 'BTCUSDT', 'target-order');
    assert.equal(result.complete, false);
    assert.ok(result.blockers.some((item: string) => item.includes('strictly below the prior-page cursor')));
  } finally {
    globalThis.fetch = originalFetch;
  }
});

