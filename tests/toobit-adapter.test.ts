import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { afterEach, test } from 'node:test';
import adapter from '../lib/exchange/toobit';
import type { ExchangeCredentials } from '../lib/exchange/types';

const credentials: ExchangeCredentials = {
  apiKey: 'test-api-key',
  apiSecret: 'test-api-secret',
  accountType: 'FUTURES',
  environment: 'LIVE',
};

const originalFetch = globalThis.fetch;
const originalEnabled = process.env.TOOBIT_LIVE_TRADING_ENABLED;
const originalAck = process.env.TOOBIT_LIVE_TRADING_ACK;

afterEach(() => {
  globalThis.fetch = originalFetch;
  if (originalEnabled === undefined) delete process.env.TOOBIT_LIVE_TRADING_ENABLED;
  else process.env.TOOBIT_LIVE_TRADING_ENABLED = originalEnabled;
  if (originalAck === undefined) delete process.env.TOOBIT_LIVE_TRADING_ACK;
  else process.env.TOOBIT_LIVE_TRADING_ACK = originalAck;
});

function mockFetch(handler: (url: URL, init?: RequestInit) => Response | Promise<Response>) {
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    return handler(new URL(String(input)), init);
  }) as typeof fetch;
}

function signature(value: string) {
  return crypto.createHmac('sha256', credentials.apiSecret).update(value).digest('hex');
}

test('Toobit adapter fails closed for Spot and Testnet credentials', async () => {
  await assert.rejects(
    adapter.getBalance({ ...credentials, accountType: 'SPOT' }),
    /USDT-M Futures accounts only/,
  );
  await assert.rejects(
    adapter.getBalance({ ...credentials, environment: 'TESTNET' }),
    /LIVE endpoints only/,
  );
});

test('signed Futures balance request uses ordered HMAC-SHA256 query parameters', async () => {
  let capturedUrl: URL | undefined;
  let capturedHeaders: Headers | undefined;
  mockFetch((url, init) => {
    capturedUrl = url;
    capturedHeaders = new Headers(init?.headers);
    return new Response(JSON.stringify([{ coin: 'USDT', balance: '10' }]), { status: 200 });
  });

  const result = await adapter.getBalance(credentials);
  assert.equal(Array.isArray(result), true);
  assert.equal(capturedUrl?.pathname, '/api/v1/futures/balance');
  assert.equal(capturedHeaders?.get('X-BB-APIKEY'), credentials.apiKey);

  const rawQuery = capturedUrl!.search.slice(1);
  const sentSignature = new URLSearchParams(rawQuery).get('signature');
  const unsignedQuery = rawQuery.replace(/&signature=[^&]+$/, '');
  assert.equal(sentSignature, signature(unsignedQuery));
  assert.match(unsignedQuery, /category=USDT/);
  assert.match(unsignedQuery, /timestamp=\d+/);
  assert.match(unsignedQuery, /recvWindow=5000/);
});

test('market order is normalized to Toobit v1 LIMIT plus priceType MARKET', async () => {
  process.env.TOOBIT_LIVE_TRADING_ENABLED = 'true';
  process.env.TOOBIT_LIVE_TRADING_ACK = 'I_UNDERSTAND_LIVE_RISK';
  let capturedBody = '';

  mockFetch((_url, init) => {
    capturedBody = String(init?.body || '');
    return new Response(JSON.stringify({ orderId: '123', status: 'NEW' }), { status: 200 });
  });

  const result = await adapter.createOrder(credentials, {
    symbol: 'BTCUSDT',
    side: 'BUY',
    type: 'MARKET',
    quantity: 2,
    clientOrderId: 'dro-test-order-001',
  });

  const params = new URLSearchParams(capturedBody);
  assert.equal(result.orderId, '123');
  assert.equal(params.get('symbol'), 'BTC-SWAP-USDT');
  assert.equal(params.get('side'), 'BUY_OPEN');
  assert.equal(params.get('type'), 'LIMIT');
  assert.equal(params.get('priceType'), 'MARKET');
  assert.equal(params.get('quantity'), '2');
  assert.equal(params.get('newClientOrderId'), 'dro-test-order-001');
  const rawBody = capturedBody.replace(/&signature=[^&]+$/, '');
  assert.equal(params.get('signature'), signature(rawBody));
});

test('explicit close side is preserved; generic BUY is never guessed as a close', async () => {
  process.env.TOOBIT_LIVE_TRADING_ENABLED = 'true';
  process.env.TOOBIT_LIVE_TRADING_ACK = 'I_UNDERSTAND_LIVE_RISK';
  let capturedBody = '';
  mockFetch((_url, init) => {
    capturedBody = String(init?.body || '');
    return new Response(JSON.stringify({ orderId: '456', status: 'NEW' }), { status: 200 });
  });

  await adapter.createOrder(credentials, {
    symbol: 'ETH-SWAP-USDT',
    side: 'BUY_CLOSE',
    type: 'LIMIT',
    quantity: 1,
    price: 2500,
    clientOrderId: 'dro-test-close-001',
  });

  assert.equal(new URLSearchParams(capturedBody).get('side'), 'BUY_CLOSE');
});

test('STOP order without a valid trigger price is rejected before network submission', async () => {
  process.env.TOOBIT_LIVE_TRADING_ENABLED = 'true';
  process.env.TOOBIT_LIVE_TRADING_ACK = 'I_UNDERSTAND_LIVE_RISK';
  let fetchCalled = false;
  mockFetch(() => {
    fetchCalled = true;
    return new Response('{}', { status: 200 });
  });

  await assert.rejects(
    adapter.createOrder(credentials, {
      symbol: 'BTCUSDT',
      side: 'SELL',
      type: 'STOP',
      quantity: 1,
      clientOrderId: 'dro-test-stop-001',
    }),
    /positive stopPrice is required/,
  );
  assert.equal(fetchCalled, false);
});

test('live order submission remains locked unless both server safeguards are set', async () => {
  delete process.env.TOOBIT_LIVE_TRADING_ENABLED;
  delete process.env.TOOBIT_LIVE_TRADING_ACK;
  let fetchCalled = false;
  mockFetch(() => {
    fetchCalled = true;
    return new Response('{}', { status: 200 });
  });

  await assert.rejects(
    adapter.createOrder(credentials, {
      symbol: 'BTCUSDT',
      side: 'BUY',
      type: 'MARKET',
      quantity: 1,
      clientOrderId: 'dro-test-locked-001',
    }),
    /live order execution is locked/i,
  );
  assert.equal(fetchCalled, false);
});
