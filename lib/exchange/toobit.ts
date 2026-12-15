import crypto from 'node:crypto';
import type { ExchangeAdapter, ExchangeCredentials, ExchangePermissions } from './types';

const BASE_URL = 'https://api.toobit.com';
const RECV_WINDOW = 5000;

type Method = 'GET' | 'POST' | 'DELETE';

function assertFutures(c: ExchangeCredentials) {
  if (c.accountType !== 'FUTURES') throw new Error('Toobit adapter currently supports USDT-M Futures accounts only.');
  if (c.environment !== 'LIVE') throw new Error('Toobit API connection is currently configured for LIVE endpoints only.');
  if (!c.apiKey || !c.apiSecret) throw new Error('Toobit API credentials are missing.');
}

function encodeParams(params: Record<string, unknown>) {
  return Object.entries(params).filter(([, value]) => value !== undefined && value !== null)
    .map(([key, value]) => encodeURIComponent(key) + '=' + encodeURIComponent(String(value))).join('&');
}

async function request(c: ExchangeCredentials, path: string, method: Method, params: Record<string, unknown> = {}, signed = false) {
  if (signed) assertFutures(c);
  const payload: Record<string, unknown> = { ...params };
  if (signed) { payload.timestamp = Date.now(); payload.recvWindow = RECV_WINDOW; }
  const unsignedQuery = encodeParams(payload);
  const signature = signed ? crypto.createHmac('sha256', c.apiSecret).update(unsignedQuery).digest('hex') : '';
  const finalParams = signed ? unsignedQuery + '&signature=' + signature : unsignedQuery;
  const url = BASE_URL + path + (method === 'GET' || method === 'DELETE' ? (finalParams ? '?' + finalParams : '') : '');
  const init: RequestInit = {
    method,
    headers: { 'X-BB-APIKEY': c.apiKey, ...(method === 'POST' ? { 'Content-Type': 'application/x-www-form-urlencoded' } : {}) },
    cache: 'no-store',
    signal: AbortSignal.timeout(12000),
  };
  if (method === 'POST') init.body = finalParams;
  const response = await fetch(url, init);
  const raw = await response.text();
  let data: any;
  try { data = raw ? JSON.parse(raw) : {}; } catch { data = { raw }; }
  if (!response.ok || (data?.code !== undefined && Number(data.code) !== 200)) {
    const message = typeof data?.msg === 'string' ? data.msg : typeof data?.message === 'string' ? data.message : 'HTTP ' + response.status;
    throw new Error('TOOBIT_' + String(data?.code || response.status) + ': ' + message);
  }
  return data;
}

function futuresSymbol(input: string) {
  const symbol = String(input || '').trim().toUpperCase();
  if (/^[A-Z0-9]+-SWAP-USDT$/.test(symbol)) return symbol;
  if (/^[A-Z0-9]+USDT$/.test(symbol)) return symbol.slice(0, -4) + '-SWAP-USDT';
  throw new Error('Invalid Toobit USDT-M Futures symbol. Use a contract such as BTC-SWAP-USDT.');
}

function dataOf(value: any): any { return value && typeof value === 'object' && 'data' in value ? value.data : value; }

const adapter: ExchangeAdapter = {
  name: 'toobit',
  async connect(c) { const result = await this.testConnection(c); if (!result.ok) throw new Error(result.message); },
  async testConnection(c) {
    try {
      assertFutures(c);
      await request(c, '/api/v1/time', 'GET');
      await request(c, '/api/v1/futures/balance', 'GET', { category: 'USDT' }, true);
      const permissions: ExchangePermissions = {
        marketData: true, accountRead: true, trading: false, withdrawals: false,
        raw: { accountType: 'FUTURES', category: 'USDT', tradingPermissionVerified: false, withdrawalsSupportedByAdapter: false },
      };
      return { ok: true, message: 'Toobit USDT-M Futures account read verified. Trading scope has not been verified.', permissions };
    } catch (error) {
      return { ok: false, message: error instanceof Error ? error.message : 'Toobit connection failed.' };
    }
  },
  async getAccount(c) {
    assertFutures(c);
    const [balance, positions] = await Promise.all([this.getBalance(c), this.getPositions(c)]);
    return { exchange: 'toobit', accountType: 'FUTURES', category: 'USDT', balance, positions };
  },
  async getBalance(c) { assertFutures(c); return dataOf(await request(c, '/api/v1/futures/balance', 'GET', { category: 'USDT' }, true)); },
  async getMarkets(c) { assertFutures(c); return dataOf(await request(c, '/api/v1/exchangeInfo', 'GET')); },
  async getTicker(c, symbol) {
    assertFutures(c);
    const contract = futuresSymbol(symbol);
    const result = dataOf(await request(c, '/quote/v1/contract/ticker/24hr', 'GET', { symbol: contract }));
    return Array.isArray(result) ? result.find((item: any) => item?.s === contract) ?? null : result;
  },
  async getOrderBook(c, symbol, limit = 100) {
    assertFutures(c);
    return dataOf(await request(c, '/quote/v1/depth', 'GET', { symbol: futuresSymbol(symbol), limit: Math.min(1000, Math.max(5, Math.floor(limit))) }));
  },
  async getKlines(c, symbol, interval, limit = 500, startTime, endTime) {
    assertFutures(c);
    const allowedIntervals = ['1m', '3m', '5m', '15m', '30m', '1h', '2h', '4h', '6h', '8h', '12h', '1d', '1w', '1M'];
    if (!allowedIntervals.includes(interval)) throw new Error('Unsupported Toobit kline interval.');
    return dataOf(await request(c, '/quote/v1/klines', 'GET', {
      symbol: futuresSymbol(symbol), interval,
      limit: Math.min(1000, Math.max(1, Math.floor(limit))),
      ...(startTime !== undefined ? { startTime } : {}),
      ...(endTime !== undefined ? { endTime } : {}),
    }));
  },
  async getRecentTrades(c, symbol, limit = 60) {
    assertFutures(c);
    return dataOf(await request(c, '/quote/v1/trades', 'GET', {
      symbol: futuresSymbol(symbol), limit: Math.min(60, Math.max(1, Math.floor(limit))),
    }));
  },
  async getMarkPrice(c, symbol) {
    assertFutures(c);
    return dataOf(await request(c, '/quote/v1/markPrice', 'GET', { symbol: futuresSymbol(symbol) }));
  },
  async getFundingRate(c, symbol) {
    assertFutures(c);
    return dataOf(await request(c, '/api/v1/futures/fundingRate', 'GET', { symbol: futuresSymbol(symbol) }));
  },
  async getOpenInterest(c, symbol) {
    assertFutures(c);
    return dataOf(await request(c, '/quote/v1/openInterest', 'GET', { symbol: futuresSymbol(symbol) }));
  },
  async getLongShortRatio(c, symbol, period, limit = 30) {
    assertFutures(c);
    const allowedPeriods = ['5m', '15m', '30m', '1h', '2h', '4h', '6h', '12h', '1d'];
    if (!allowedPeriods.includes(period)) throw new Error('Unsupported Toobit long/short ratio period.');
    return dataOf(await request(c, '/quote/v1/globalLongShortAccountRatio', 'GET', {
      symbol: futuresSymbol(symbol), period, limit: Math.min(500, Math.max(1, Math.floor(limit))),
    }));
  },
  async getOpenOrders(c, symbol) {
    assertFutures(c);
    return dataOf(await request(c, '/api/v1/futures/openOrders', 'GET', { ...(symbol ? { symbol: futuresSymbol(symbol) } : {}), category: 'USDT' }, true));
  },
  async getOrderHistory(c, symbol, limit = 50) {
    assertFutures(c);
    return dataOf(await request(c, '/api/v1/futures/historyOrders', 'GET', { ...(symbol ? { symbol: futuresSymbol(symbol) } : {}), category: 'USDT', limit: Math.min(1000, Math.max(1, Math.floor(limit))) }, true));
  },
  async getPositions(c) { assertFutures(c); return dataOf(await request(c, '/api/v1/futures/positions', 'GET', { category: 'USDT' }, true)); },
  async createOrder(c, input) {
    assertFutures(c);
    if (process.env.TOOBIT_LIVE_TRADING_ENABLED !== 'true' || process.env.TOOBIT_LIVE_TRADING_ACK !== 'I_UNDERSTAND_LIVE_RISK') throw new Error('Toobit live order execution is locked. Both explicit server-side safeguards must be configured after execution and protection validation.');
    const source = { ...input } as Record<string, unknown>;
    const requestedSide = String(source.side || '').toUpperCase();
    const side = requestedSide === 'BUY' ? 'BUY_OPEN' : requestedSide === 'SELL' ? 'SELL_OPEN' : requestedSide;
    if (!['BUY_OPEN', 'SELL_OPEN', 'BUY_CLOSE', 'SELL_CLOSE'].includes(side)) throw new Error('Toobit Futures side must be BUY/SELL or BUY_OPEN/SELL_OPEN/BUY_CLOSE/SELL_CLOSE.');
    const requestedType = String(source.type || 'LIMIT').toUpperCase();
    if (!['LIMIT', 'MARKET', 'STOP'].includes(requestedType)) throw new Error('Unsupported Toobit Futures order type.');
    const type = requestedType === 'MARKET' ? 'LIMIT' : requestedType;
    const clientOrderId = String(source.newClientOrderId || source.clientOrderId || '').trim();
    if (!clientOrderId) throw new Error('A unique newClientOrderId is required for safe order reconciliation.');
    const quantity = Number(source.quantity);
    if (!Number.isFinite(quantity) || quantity <= 0) throw new Error('Order quantity must be a positive finite number of contracts.');
    const priceType = requestedType === 'MARKET' ? 'MARKET' : String(source.priceType || 'INPUT').toUpperCase();
    if (!['INPUT', 'MARKET'].includes(priceType)) throw new Error('priceType must be INPUT or MARKET.');
    if (type === 'LIMIT' && priceType === 'INPUT' && (!Number.isFinite(Number(source.price)) || Number(source.price) <= 0)) throw new Error('A positive limit price is required for INPUT priceType.');
    if (type === 'STOP' && (!Number.isFinite(Number(source.stopPrice)) || Number(source.stopPrice) <= 0)) throw new Error('A positive stopPrice is required for STOP orders.');
    if (type === 'STOP' && priceType === 'INPUT' && (!Number.isFinite(Number(source.price)) || Number(source.price) <= 0)) throw new Error('A positive trigger limit price is required when STOP uses INPUT priceType.');
    if (type === 'STOP' && source.timeInForce) throw new Error('timeInForce is supported only for regular LIMIT orders.');
    const allowed = ['quantity', 'valueQuantity', 'price', 'stopPrice', 'timeInForce', 'takeProfit', 'tpTriggerBy', 'tpLimitPrice', 'tpOrderType', 'stopLoss', 'slTriggerBy', 'slLimitPrice', 'slOrderType'];
    const payload: Record<string, unknown> = {
      symbol: futuresSymbol(String(source.symbol || '')),
      side,
      type,
      priceType,
      newClientOrderId: clientOrderId,
      quantity: String(source.quantity),
    };
    for (const key of allowed) if (source[key] !== undefined) payload[key] = source[key];
    for (const key of ['takeProfit', 'stopLoss', 'stopPrice']) {
      if (payload[key] !== undefined && (!Number.isFinite(Number(payload[key])) || Number(payload[key]) <= 0)) throw new Error(key + ' must be a positive finite price.');
    }
    for (const key of ['tpTriggerBy', 'slTriggerBy']) {
      const value = payload[key];
      if (value !== undefined && !['MARK_PRICE', 'CONTRACT_PRICE'].includes(String(value))) throw new Error(key + ' must be MARK_PRICE or CONTRACT_PRICE.');
    }
    if (type === 'LIMIT' && priceType === 'INPUT' && !payload.timeInForce) payload.timeInForce = 'GTC';
    if (payload.timeInForce && !['GTC', 'FOK', 'IOC', 'POST_ONLY'].includes(String(payload.timeInForce))) throw new Error('Unsupported Toobit timeInForce.');
    return dataOf(await request(c, '/api/v1/futures/order', 'POST', { ...payload, category: 'USDT' }, true));
  },
  async cancelOrder(c, symbol, orderId, clientOrderId, orderType = 'LIMIT') {
    assertFutures(c);
    if (!orderId && !clientOrderId) throw new Error('orderId or clientOrderId is required.');
    return dataOf(await request(c, '/api/v1/futures/order', 'DELETE', { symbol: futuresSymbol(symbol), ...(orderId ? { orderId } : { origClientOrderId: clientOrderId }), type: orderType, category: 'USDT' }, true));
  },
  async getOrderStatus(c, symbol, orderId, clientOrderId, orderType = 'LIMIT') {
    assertFutures(c);
    if (!orderId && !clientOrderId) throw new Error('orderId or clientOrderId is required.');
    return dataOf(await request(c, '/api/v1/futures/order', 'GET', { symbol: futuresSymbol(symbol), ...(orderId ? { orderId } : { origClientOrderId: clientOrderId }), type: orderType, category: 'USDT' }, true));
  },
};

export default adapter;
