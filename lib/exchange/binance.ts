import crypto from 'node:crypto';
import type { ExchangeAdapter, ExchangeCredentials, ExchangePermissions } from './types';
import { fetchAllBinanceOrderFills } from './fill-pagination';
import { validateBinanceOrderFilters, type BinanceMarket } from './binance-filters';

type Method = 'GET' | 'POST' | 'DELETE';
const base = (c: ExchangeCredentials) => {
  if (c.accountType === 'FUTURES') {
    return c.environment === 'TESTNET' ? 'https://testnet.binancefuture.com' : 'https://fapi.binance.com';
  }
  return c.environment === 'TESTNET' ? 'https://testnet.binance.vision' : 'https://api.binance.com';
};
const endpoint = (c: ExchangeCredentials, spot: string, futures: string) => c.accountType === 'FUTURES' ? futures : spot;
function qs(p: Record<string, unknown>) {
  return Object.entries(p).filter(([, v]) => v !== undefined && v !== null)
    .map(([k, v]) => encodeURIComponent(k) + '=' + encodeURIComponent(String(v))).join('&');
}
async function request(c: ExchangeCredentials, path: string, method: Method, params: Record<string, unknown> = {}, signed = false) {
  const p = { ...params } as Record<string, unknown>;
  if (c.accountType === 'FUTURES' && method === 'POST') {
    if (p.newOrderRespType === 'FULL') p.newOrderRespType = 'RESULT';
    // USD-M futures uses STOP / TAKE_PROFIT market triggers rather than Spot's limit variants.
    if (p.type === 'STOP_LOSS_LIMIT' || p.type === 'STOP_LOSS') { p.type = 'STOP_MARKET'; delete p.timeInForce; delete p.price; }
    if (p.type === 'TAKE_PROFIT_LIMIT' || p.type === 'TAKE_PROFIT') { p.type = 'TAKE_PROFIT_MARKET'; delete p.timeInForce; delete p.price; }
  }
  if (signed) { p.timestamp = Date.now(); p.recvWindow = 5000; }
  const unsignedQuery = qs(p);
  const query = signed ? unsignedQuery + '&signature=' + crypto.createHmac('sha256', c.apiSecret).update(unsignedQuery).digest('hex') : unsignedQuery;
  const res = await fetch(base(c) + path + (query ? '?' + query : ''), {
    method, headers: { 'X-MBX-APIKEY': c.apiKey, 'Content-Type': 'application/x-www-form-urlencoded' },
    cache: 'no-store', signal: AbortSignal.timeout(10000)
  });
  const body = await res.text();
  let data: any; try { data = JSON.parse(body); } catch { data = { raw: body }; }
  if (!res.ok) throw new Error(typeof data?.msg === 'string' ? 'BINANCE_' + String(data.code || res.status) + ': ' + data.msg : 'BINANCE_' + res.status);
  return data;
}
const adapter: ExchangeAdapter = {
  name: 'binance',
  async connect(c) { const result = await this.testConnection(c); if (!result.ok) throw new Error(result.message); },
  async testConnection(c) {
    try {
      const a = await request(c, endpoint(c, '/api/v3/account', '/fapi/v2/account'), 'GET', {}, true);
      const permissions: ExchangePermissions = {
        marketData: true, accountRead: true, trading: Boolean(a?.canTrade),
        withdrawals: c.accountType === 'FUTURES' ? false : Boolean(a?.canWithdraw),
        raw: { canTrade: a?.canTrade, canWithdraw: a?.canWithdraw, accountType: c.accountType }
      };
      return { ok: true, message: 'Connected to Binance ' + c.accountType + '.', permissions };
    } catch (e) { return { ok: false, message: e instanceof Error ? e.message : 'Connection failed' }; }
  },
  async getAccount(c) { return request(c, endpoint(c, '/api/v3/account', '/fapi/v2/account'), 'GET', {}, true); },
  async getBalance(c) {
    if (c.accountType === 'FUTURES') {
      const a = await request(c, '/fapi/v2/balance', 'GET', {}, true);
      return (Array.isArray(a) ? a : []).filter((x: any) => Number(x.availableBalance ?? x.balance) > 0);
    }
    const a = await this.getAccount(c);
    return (a.balances || []).filter((x: any) => Number(x.free) > 0 || Number(x.locked) > 0);
  },
  async getMarkets(c) { return request(c, endpoint(c, '/api/v3/exchangeInfo', '/fapi/v1/exchangeInfo'), 'GET'); },
  async getTicker(c, s) { return request(c, endpoint(c, '/api/v3/ticker/24hr', '/fapi/v1/ticker/24hr'), 'GET', { symbol: s.toUpperCase() }); },
  async getOrderBook(c, s, l = 100) { return request(c, endpoint(c, '/api/v3/depth', '/fapi/v1/depth'), 'GET', { symbol: s.toUpperCase(), limit: l }); },
  async getOpenOrders(c, s) { return request(c, endpoint(c, '/api/v3/openOrders', '/fapi/v1/openOrders'), 'GET', { symbol: s?.toUpperCase() }, true); },
  async getOrderHistory(c, s, l = 50) { return request(c, endpoint(c, '/api/v3/allOrders', '/fapi/v1/allOrders'), 'GET', { symbol: s.toUpperCase(), limit: l }, true); },
  async getPositionMode(c) {
    if (c.accountType !== 'FUTURES') throw new Error('Position mode is available only for Futures accounts.');
    return request(c, '/fapi/v1/positionSide/dual', 'GET', {}, true);
  },
  async getPositions(c) {
    if (c.accountType === 'FUTURES') return { accountType: c.accountType, positions: await request(c, '/fapi/v2/positionRisk', 'GET', {}, true) };
    return { accountType: c.accountType, positions: [], note: 'Spot positions are represented by asset balances.' };
  },
  async getProtectionOrders(c, symbol) {
    if (c.accountType !== 'FUTURES') {
      return { orders: [], complete: true, blockers: [], source: 'BINANCE_SPOT_NO_MARGIN_POSITIONS' };
    }
    const [regularRows, algoRows] = await Promise.all([
      request(c, '/fapi/v1/openOrders', 'GET', { symbol: symbol?.toUpperCase() }, true),
      request(c, '/fapi/v1/openAlgoOrders', 'GET', { symbol: symbol?.toUpperCase(), algoType: 'CONDITIONAL' }, true),
    ]);
    if (!Array.isArray(regularRows) || !Array.isArray(algoRows)) {
      throw new Error('BINANCE_PROTECTION_INVALID_RESPONSE: Regular or conditional open-orders response is not an array.');
    }
    const regular = regularRows.map((row: any) => ({
      ...row,
      symbol: String(row?.symbol || '').toUpperCase(),
      type: String(row?.type || row?.origType || '').toUpperCase(),
      status: String(row?.status || '').toUpperCase(),
      side: String(row?.side || '').toUpperCase(),
      positionSide: String(row?.positionSide || 'BOTH').toUpperCase(),
      reduceOnly: row?.reduceOnly === true || String(row?.reduceOnly).toLowerCase() === 'true',
      closePosition: row?.closePosition === true || String(row?.closePosition).toLowerCase() === 'true',
      quantity: row?.origQty ?? row?.quantity,
      baseQuantity: row?.origQty ?? row?.quantity,
      orderSource: 'REGULAR',
    }));
    const conditional = algoRows.map((row: any) => ({
      ...row,
      symbol: String(row?.symbol || '').toUpperCase(),
      type: String(row?.orderType || row?.type || '').toUpperCase(),
      status: String(row?.algoStatus || row?.status || '').toUpperCase(),
      side: String(row?.side || '').toUpperCase(),
      positionSide: String(row?.positionSide || 'BOTH').toUpperCase(),
      reduceOnly: row?.reduceOnly === true || String(row?.reduceOnly).toLowerCase() === 'true',
      closePosition: row?.closePosition === true || String(row?.closePosition).toLowerCase() === 'true',
      quantity: row?.quantity ?? row?.origQty,
      baseQuantity: row?.quantity ?? row?.origQty,
      orderSource: 'ALGO_CONDITIONAL',
      algoId: row?.algoId,
    }));
    const complete = regularRows.length < 1000 && algoRows.length < 1000;
    const blockers = complete ? [] : ['Binance returned 1,000 or more regular or conditional open orders; snapshot completeness cannot be verified.'];
    return {
      orders: [...regular, ...conditional],
      complete,
      blockers,
      source: 'BINANCE_FUTURES_REGULAR_AND_ALGO_OPEN_ORDERS',
    };
  },
  async createOrder(c, p) {
    // Verify live exchange filters before submitting; never silently round the user's requested size.
    const raw = p as Record<string, unknown>;
    const symbol = String(raw.symbol || '').toUpperCase();
    if (!symbol) throw new Error('BINANCE_SYMBOL_REQUIRED: symbol is required for filter validation.');
    const markets = await this.getMarkets(c);
    const market = (Array.isArray(markets?.symbols) ? markets.symbols : []).find((item: BinanceMarket) => item.symbol === symbol) as BinanceMarket | undefined;
    const marketOrder = String(raw.type || '').toUpperCase().includes('MARKET');
    let referencePrice = raw.price ?? raw.stopPrice;
    if (raw.quantity !== undefined && raw.quantity !== null && (referencePrice === undefined || referencePrice === null)) {
      const ticker = await this.getTicker(c, symbol);
      referencePrice = ticker?.lastPrice ?? ticker?.price;
    }
    validateBinanceOrderFilters({
      market,
      quantity: raw.quantity,
      quoteQuantity: raw.quoteOrderQty,
      price: referencePrice,
      marketOrder,
    });
    // Binance REST uses newClientOrderId on order submission; clientOrderId is our internal adapter field.
    const normalized = { ...p } as Record<string, unknown>;
    if (normalized.clientOrderId !== undefined) {
      normalized.newClientOrderId = normalized.clientOrderId;
      delete normalized.clientOrderId;
    }
    if (c.accountType === 'FUTURES') {
      const payload = { ...normalized };
      // Spot quoteOrderQty is not a Futures order parameter.
      if (payload.quoteOrderQty !== undefined) throw new Error('quoteOrderQty is Spot-only; Futures requires an explicit quantity.');
      const requestedLeverage = payload.leverage;
      delete payload.leverage;
      if (requestedLeverage !== undefined) {
        const leverage = Number(requestedLeverage);
        if (!Number.isInteger(leverage) || leverage < 1 || leverage > 125) throw new Error('Futures leverage must be an integer from 1 to 125.');
        // Set leverage only for an entry request that explicitly asks for it. A reduceOnly close must not reset leverage.
        if (payload.reduceOnly !== true) await request(c, '/fapi/v1/leverage', 'POST', { symbol: String(payload.symbol || '').toUpperCase(), leverage }, true);
      }
      return request(c, '/fapi/v1/order', 'POST', payload, true);
    }
    return request(c, '/api/v3/order', 'POST', normalized, true);
  },
  async cancelOrder(c, s, o, cid) { return request(c, endpoint(c, '/api/v3/order', '/fapi/v1/order'), 'DELETE', { symbol: s.toUpperCase(), orderId: o, origClientOrderId: cid }, true); },
  async getOrderStatus(c, s, o, cid) { return request(c, endpoint(c, '/api/v3/order', '/fapi/v1/order'), 'GET', { symbol: s.toUpperCase(), orderId: o, origClientOrderId: cid }, true); },
  async getOrderTrades(c, s, o) {
    const path = endpoint(c, '/api/v3/myTrades', '/fapi/v1/userTrades');
    return fetchAllBinanceOrderFills(
      (fromId, limit) => request(c, path, 'GET', {
        symbol: s.toUpperCase(), orderId: o, limit, fromId,
      }, true),
      { pageLimit: 1000, maxPages: 20 },
    );
  }
};
export default adapter;
