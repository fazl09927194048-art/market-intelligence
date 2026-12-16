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

test('paginates all Toobit open orders and advances with the last orderId', async () => {
  const originalFetch = globalThis.fetch;
  const requestedCursors: string[] = [];
  // Toobit's legacy Futures cursor semantics return order IDs below the cursor.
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
      /TOOBIT_OPEN_ORDERS_MISSING_ID/,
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
