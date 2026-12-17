import assert from 'node:assert/strict';
import test from 'node:test';
import adapter from '../lib/exchange/toobit';
import type { ExchangeCredentials } from '../lib/exchange/types';

const credentials: ExchangeCredentials = {
  apiKey: 'test-key',
  apiSecret: 'test-secret',
  environment: 'LIVE',
  accountType: 'FUTURES',
};

function jsonResponse(data: unknown) {
  return new Response(JSON.stringify({ code: 200, msg: 'success', data }), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  });
}

function protection(orderId: string) {
  return {
    orderId,
    symbol: 'BTC-SWAP-USDT',
    side: 'SELL',
    positionSide: 'LONG',
    type: 'STOP_MARKET',
    stopPrice: '90000',
    origQty: '2',
    status: 'ORDER_NEW',
  };
}

test('paginates Toobit protection orders and returns complete only after a short final page', async () => {
  const originalFetch = globalThis.fetch;
  const cursors: string[] = [];
  const firstPage = Array.from({ length: 1000 }, (_, i) => protection(String(1000 + i)));
  try {
    (globalThis as any).fetch = async (input: string | URL | Request) => {
      const url = new URL(String(input));
      if (url.pathname === '/api/v1/exchangeInfo') {
        return jsonResponse({ contracts: [{ symbol: 'BTC-SWAP-USDT', contractMultiplier: '0.001' }] });
      }
      const category = url.searchParams.get('stopCategory');
      if (category === 'STOP_PROFIT_LOSS') return jsonResponse([]);
      cursors.push(url.searchParams.get('orderId') || '');
      return jsonResponse(cursors.length === 1 ? firstPage : [protection('2500')]);
    };
    const result = await adapter.getProtectionOrders!(credentials, 'BTCUSDT');
    assert.equal(result.complete, true);
    assert.equal(result.orders.length, 1001);
    assert.deepEqual(cursors, ['', '1999']);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('marks protection pagination incomplete when an order ID is malformed', async () => {
  const originalFetch = globalThis.fetch;
  try {
    (globalThis as any).fetch = async (input: string | URL | Request) => {
      const url = new URL(String(input));
      if (url.pathname === '/api/v1/exchangeInfo') {
        return jsonResponse({ contracts: [{ symbol: 'BTC-SWAP-USDT', contractMultiplier: '0.001' }] });
      }
      if (url.searchParams.get('stopCategory') === 'STOP_PROFIT_LOSS') return jsonResponse([]);
      return jsonResponse([protection('not-a-number')]);
    };
    const result = await adapter.getProtectionOrders!(credentials, 'BTCUSDT');
    assert.equal(result.complete, false);
    assert.ok(result.blockers.some((item: string) => item.includes('invalid signed 64-bit order ID')));
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('marks protection pagination incomplete when an order repeats across pages', async () => {
  const originalFetch = globalThis.fetch;
  const cursors: string[] = [];
  const firstPage = Array.from({ length: 1000 }, (_, i) => protection(String(1000 + i)));
  try {
    (globalThis as any).fetch = async (input: string | URL | Request) => {
      const url = new URL(String(input));
      if (url.pathname === '/api/v1/exchangeInfo') {
        return jsonResponse({ contracts: [{ symbol: 'BTC-SWAP-USDT', contractMultiplier: '0.001' }] });
      }
      if (url.searchParams.get('stopCategory') === 'STOP_PROFIT_LOSS') return jsonResponse([]);
      cursors.push(url.searchParams.get('orderId') || '');
      return jsonResponse(cursors.length === 1 ? firstPage : [protection('1999')]);
    };
    const result = await adapter.getProtectionOrders!(credentials, 'BTCUSDT');
    assert.equal(result.complete, false);
    assert.ok(result.blockers.some((item: string) => item.includes('duplicate order ID')));
  } finally {
    globalThis.fetch = originalFetch;
  }
});
