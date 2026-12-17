import crypto from 'node:crypto';
import type { ExchangeAdapter, ExchangeCredentials, ExchangePermissions } from './types';

const BASE_URL = 'https://api.toobit.com';
const RECV_WINDOW = 5000;
type Method = 'GET' | 'POST' | 'DELETE';

function assertFutures(c: ExchangeCredentials) {
  if (c.accountType !== 'FUTURES') throw new Error('Toobit adapter supports USDT-M Futures accounts only.');
  if (c.environment !== 'LIVE') throw new Error('Toobit API adapter is configured for LIVE read-only endpoints only; Testnet is not supported.');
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
  let response: Response | undefined;
  let lastNetworkError: unknown;
  for (let attempt = 0; attempt < (method === 'GET' ? 3 : 1); attempt++) {
    try {
      response = await fetch(url, { ...init, signal: AbortSignal.timeout(12000) });
      if (response.status === 429) {
        const resetAt = Number(response.headers.get('X-Api-Limit-Reset-Timestamp') || 0);
        const waitMs = resetAt > Date.now() ? resetAt - Date.now() : 0;
        if (method === 'GET' && attempt < 2 && waitMs > 0 && waitMs <= 5000) {
          await new Promise(resolve => setTimeout(resolve, waitMs + 50));
          continue;
        }
        throw new Error('TOOBIT_RATE_LIMITED: Request limit reached; retry only after the exchange reset timestamp.');
      }
      if (response.status >= 500 && method === 'GET' && attempt < 2) {
        await new Promise(resolve => setTimeout(resolve, 250 * (attempt + 1)));
        continue;
      }
      break;
    } catch (error) {
      lastNetworkError = error;
      if (error instanceof Error && error.message.startsWith('TOOBIT_RATE_LIMITED')) throw error;
      if (attempt >= 2 || method !== 'GET') throw new Error('TOOBIT_NETWORK_ERROR: Safe read request failed after bounded retries.');
      await new Promise(resolve => setTimeout(resolve, 200 * (attempt + 1)));
    }
  }
  if (!response) throw new Error(lastNetworkError ? 'TOOBIT_NETWORK_ERROR: Safe read request failed.' : 'TOOBIT_NETWORK_ERROR: No response received.');
  const raw = await response.text();
  let data: any;
  try { data = raw ? JSON.parse(raw) : {}; } catch { data = { raw: '[unparseable response]' }; }
  if (!response.ok || (data?.code !== undefined && Number(data.code) !== 200)) {
    const message = typeof data?.msg === 'string' ? data.msg : typeof data?.message === 'string' ? data.message : 'HTTP ' + response.status;
    throw new Error('TOOBIT_' + String(data?.code || response.status) + ': ' + message);
  }
  return data;
}
function dataOf(value: any): any { return value && typeof value === 'object' && 'data' in value ? value.data : value; }
export function toobitContractSymbol(input: string) {
  const symbol = String(input || '').trim().toUpperCase();
  if (/^[A-Z0-9]+-SWAP-USDT$/.test(symbol)) return symbol;
  if (/^[A-Z0-9]+USDT$/.test(symbol)) return symbol.slice(0, -4) + '-SWAP-USDT';
  throw new Error('Invalid Toobit USDT-M Futures symbol. Use BTCUSDT or BTC-SWAP-USDT format.');
}
export function normalizeToobitSymbol(input: unknown) {
  const symbol = String(input || '').trim().toUpperCase();
  return symbol.replace(/-SWAP-/g, '');
}

function multiplyDecimalStrings(left: unknown, right: unknown): string {
  const parse = (value: unknown) => {
    const text = String(value ?? '').trim();
    if (!/^\d+(?:\.\d+)?$/.test(text)) {
      throw new Error('Toobit fill quantity or contract multiplier is not a plain decimal; reconciliation is blocked.');
    }
    const [whole, fraction = ''] = text.split('.');
    return { digits: BigInt(whole + fraction), scale: fraction.length };
  };
  const a = parse(left);
  const b = parse(right);
  const product = a.digits * b.digits;
  const scale = a.scale + b.scale;
  if (scale === 0) return product.toString();
  const padded = product.toString().padStart(scale + 1, '0');
  const whole = padded.slice(0, -scale);
  const fraction = padded.slice(-scale).replace(/0+$/, '');
  return fraction ? whole + '.' + fraction : whole;
}
function canonicalDecimal(value: unknown): string {
  if (typeof value !== 'string' && typeof value !== 'number') {
    throw new Error('Toobit quantity is missing or is not a primitive decimal; reconciliation is blocked.');
  }
  const text = String(value).trim();
  if (!/^\\d+(?:\\.\\d+)?$/.test(text)) {
    throw new Error('Toobit quantity is missing or malformed; reconciliation is blocked.');
  }
  const [whole, fraction = ''] = text.split('.');
  const normalizedFraction = fraction.replace(/0+$/, '');
  return normalizedFraction ? BigInt(whole).toString() + '.' + normalizedFraction : BigInt(whole).toString();
}
function sumDecimalStrings(values: unknown[]): string {
  const parts = values.map(value => canonicalDecimal(value).split('.'));
  const scale = Math.max(0, ...parts.map(([, fraction = '']) => fraction.length));
  const total = parts.reduce((sum, [whole, fraction = '']) =>
    sum + BigInt(whole + fraction.padEnd(scale, '0')), 0n);
  const padded = total.toString().padStart(scale + 1, '0');
  return canonicalDecimal(scale ? padded.slice(0, -scale) + '.' + padded.slice(-scale) : padded);
}
function normalizeOrder(row: any) {
  const multiplier = Number(row?.contractMultiplier);
  const originalContracts = Number(row?.origQty ?? row?.quantity);
  const executedContracts = Number(row?.executedQty ?? row?.executeQty ?? 0);
  if (!Number.isFinite(multiplier) || multiplier <= 0 ||
      !Number.isFinite(originalContracts) || originalContracts < 0 ||
      !Number.isFinite(executedContracts) || executedContracts < 0) {
    throw new Error('Toobit order response is missing a valid contractMultiplier or contract quantity; reconciliation is blocked.');
  }
  const rawSide = String(row?.side || '').toUpperCase();
  const side = rawSide.startsWith('BUY') ? 'BUY' : rawSide.startsWith('SELL') ? 'SELL' : rawSide;
  const positionSide = rawSide.endsWith('_OPEN') || rawSide.endsWith('_CLOSE')
    ? (rawSide.startsWith('BUY') ? 'LONG' : 'SHORT')
    : String(row?.positionSide || '').toUpperCase();
  const status = String(row?.status || '').toUpperCase();
  return {
    ...row,
    symbol: normalizeToobitSymbol(row?.symbol),
    side,
    positionSide: positionSide || undefined,
    reduceOnly: rawSide.endsWith('_CLOSE') || row?.reduceOnly === true,
    status: status === 'ORDER_NEW' ? 'NEW' : status === 'ORDER_CANCELED' ? 'CANCELED' : status,
    contractMultiplier: multiplier,
    contractQuantity: originalContracts,
    executedContracts,
    origQty: String(originalContracts * multiplier),
    quantity: String(originalContracts * multiplier),
    executedQty: String(executedContracts * multiplier),
    avgPrice: row?.avgPrice ?? '0',
    quantityUnit: 'BASE_ASSET',
    clientOrderId: row?.clientOrderId ?? row?.newClientOrderId,
  };
}
function normalizePosition(row: any, multiplier: number) {
  const direction = String(row?.side || '').toUpperCase();
  const contracts = Number(row?.position);
  if (!Number.isFinite(multiplier) || multiplier <= 0 || !Number.isFinite(contracts) || contracts < 0) {
    throw new Error('Toobit position is missing a valid contract multiplier or contract quantity; reconciliation is blocked.');
  }
  const signed = Math.abs(contracts) * multiplier * (direction === 'SHORT' ? -1 : 1);
  return {
    ...row,
    symbol: normalizeToobitSymbol(row?.symbol),
    positionAmt: signed,
    quantity: Math.abs(signed),
    quantityUnit: 'BASE_ASSET',
    contractQuantity: contracts,
    contractMultiplier: multiplier,
    positionSide: direction === 'LONG' || direction === 'SHORT' ? direction : undefined,
    entryPrice: row?.avgPrice,
    markPrice: row?.markPrice ?? row?.lastPrice,
    unRealizedProfit: row?.unrealizedPnL,
    raw: row,
  };
}
export function toobitArrayData(value: unknown): any[] {
  const result = dataOf(value);
  if (!Array.isArray(result)) {
    throw new Error('TOOBIT_INVALID_ARRAY_RESPONSE: Exchange response did not contain a verified array; reconciliation must remain inconclusive.');
  }
  return result;
}



async function fetchOpenAlgoOrders(c: ExchangeCredentials, symbol: string | undefined, stopCategory: 'STOP' | 'STOP_PROFIT_LOSS') {
  const rows: any[] = [];
  const blockers: string[] = [];
  const seen = new Set<string>();
  let cursor: string | undefined;
  const limit = 1000;
  let complete = false;
  let pagesScanned = 0;
  for (let page = 0; page < 10; page++) {
    pagesScanned++;
    const response = await request(c, '/api/v2/futures/open-algo-orders', 'GET', {
      ...(symbol ? { symbol: toobitContractSymbol(symbol) } : {}),
      stopCategory, category: 'USDT', limit, ...(cursor ? { orderId: cursor } : {}),
    }, true);
    const batch = toobitArrayData(response);
    if (batch.length > limit) { blockers.push('Toobit returned more open algo rows than requested.'); break; }
    for (const row of batch) {
      const id = String(row?.orderId ?? '').trim();
      if (!/^\d+$/.test(id) || BigInt(id) <= 0n || BigInt(id) > 9223372036854775807n) {
        blockers.push('Toobit open algo pagination contains a missing or invalid signed 64-bit order ID.');
        continue;
      }
      if (seen.has(id)) { blockers.push('Toobit open algo pagination contains a duplicate order ID; completeness is unverified.'); continue; }
      seen.add(id);
      rows.push({ ...row, symbol: normalizeToobitSymbol(row.symbol), orderId: id,
        contractQuantity: Number(row.origQty ?? 0), quantityUnit: 'CONTRACTS',
        protectionFamily: stopCategory, stopCategory });
    }
    if (blockers.length) break;
    if (batch.length < limit) { complete = true; break; }
    // Toobit documents orderId as a cursor but does not specify response sort
    // order. Use the final row's ID as the next cursor without assuming ascending
    // or descending order; duplicate detection and bounded pages fail closed.
    const nextCursor = String(batch[batch.length - 1]?.orderId ?? '').trim();
    if (!/^\d+$/.test(nextCursor) || nextCursor === cursor) {
      blockers.push('Toobit open algo cursor is missing or did not advance.');
      break;
    }
    cursor = nextCursor;
  }
  if (!complete && blockers.length === 0) blockers.push('Toobit open algo pagination reached the 10-page safety cap.');
  return { rows, complete, blockers, pagesScanned, source: 'TOOBIT_V2_OPEN_ALGO_ORDERS', stopCategory };
}

const adapter: ExchangeAdapter = {
  name: 'toobit',
  async connect(c) { const result = await this.testConnection(c); if (!result.ok) throw new Error(result.message); },
  async testConnection(c) {
    try {
      assertFutures(c);
      const [marketProbe, balanceProbe] = await Promise.all([
        request(c, '/quote/v1/contract/ticker/24hr', 'GET', { symbol: 'BTC-SWAP-USDT' }),
        request(c, '/api/v1/futures/balance', 'GET', { category: 'USDT' }, true),
      ]);
      const marketRows = toobitArrayData(marketProbe);
      if (marketRows.length === 0) throw new Error('Toobit public market-data probe returned no ticker rows.');
      const balanceRows = dataOf(balanceProbe);
      if (!Array.isArray(balanceRows) || balanceRows.length === 0) throw new Error('Toobit account-read probe returned no balance rows.');
      const permissions: ExchangePermissions = {
        marketData: true,
        accountRead: true,
        trading: false,
        withdrawals: false,
        raw: { accountType: 'FUTURES', category: 'USDT', marketDataVerified: true, accountReadVerified: true, tradingPermissionVerified: false, withdrawalsNotUsed: true, executionEnabled: false, verification: 'LIVE_READ_ONLY_PROBES', reason: 'Order submission remains disabled pending full lifecycle and native protection certification.' },
      };
      return { ok: true, message: 'Toobit USDT-M Futures read-only connection verified. Live order execution remains disabled.', permissions };
    } catch (error) {
      return { ok: false, message: error instanceof Error ? error.message : 'Toobit connection failed.' };
    }
  },
  async getAccount(c) {
    assertFutures(c);
    const [balance, positions] = await Promise.all([this.getBalance(c), this.getPositions(c)]);
    return { exchange: 'toobit', accountType: 'FUTURES', category: 'USDT', balance, positions };
  },
  async getBalance(c) {
    assertFutures(c);
    return dataOf(await request(c, '/api/v1/futures/balance', 'GET', { category: 'USDT' }, true));
  },
  async getMarkets(c) {
    assertFutures(c);
    const raw = dataOf(await request(c, '/api/v1/exchangeInfo', 'GET'));
    const contracts = Array.isArray(raw?.contracts) ? raw.contracts : [];
    return {
      ...raw,
      symbols: contracts.filter((item: any) => String(item?.symbol || '').includes('-SWAP-')).map((item: any) => ({
        ...item,
        contractSymbol: item.symbol,
        symbol: normalizeToobitSymbol(item.symbol),
        quoteAsset: item.quoteAsset || 'USDT',
        contractMultiplier: item.contractMultiplier,
        quantityUnit: 'BASE_ASSET',
        minTradePrecision: item.minTradePrecision,
        marketType: 'USDT_M_PERPETUAL',
        // Keep native contract filters unchanged. Missing MARKET_LOT_SIZE or a zero
        // minimum notional must remain missing/invalid and therefore fail preflight.
      })),
    };
  },
  async getTicker(c, symbol) {
    assertFutures(c);
    const contract = toobitContractSymbol(symbol);
    const rows = toobitArrayData(await request(c, '/quote/v1/contract/ticker/24hr', 'GET', { symbol: contract }));
    const row = rows.find((item: any) => String(item?.s || item?.symbol || '').toUpperCase() === contract) || rows[0];
    if (!row) return null;
    const last = row.c ?? row.lastPrice ?? row.price;
    return { ...row, symbol: normalizeToobitSymbol(contract), lastPrice: last, price: last, bidPrice: row.b, askPrice: row.a, closeTime: row.t };
  },
  async getOrderBook(c, symbol, limit = 100) {
    assertFutures(c);
    const data = dataOf(await request(c, '/quote/v1/depth', 'GET', {
      symbol: toobitContractSymbol(symbol), limit: Math.min(1000, Math.max(5, Math.floor(limit))),
    }));
    return { ...data, symbol: normalizeToobitSymbol(symbol), bids: data?.bids ?? data?.b ?? [], asks: data?.asks ?? data?.a ?? [], lastUpdateId: data?.lastUpdateId ?? data?.t };
  },
  async getOpenOrders(c, symbol) {
    assertFutures(c);
    const rows: any[] = [];
    const seen = new Set<string>();
    const pageLimit = 1000;
    const maxPages = 20;
    let cursor: string | undefined;
    let complete = false;
    for (let page = 0; page < maxPages; page++) {
      const batch = toobitArrayData(await request(c, '/api/v2/futures/open-orders', 'GET', {
        ...(symbol ? { symbol: toobitContractSymbol(symbol) } : {}),
        category: 'USDT', limit: pageLimit, ...(cursor ? { orderId: cursor } : {}),
      }, true));
      if (batch.length > pageLimit) {
        throw new Error('TOOBIT_OPEN_ORDERS_PAGE_OVERFLOW: Exchange returned more rows than requested; reconciliation is blocked.');
      }
      for (const raw of batch) {
        const id = String(raw?.orderId ?? '').trim();
        if (!/^\d+$/.test(id) || BigInt(id) <= 0n || BigInt(id) > 9223372036854775807n) {
          throw new Error('TOOBIT_OPEN_ORDERS_INVALID_ID: An open order has a missing or invalid signed 64-bit orderId; reconciliation is blocked.');
        }
        if (seen.has(id)) throw new Error('TOOBIT_OPEN_ORDERS_DUPLICATE_ID: Pagination returned a duplicate orderId; reconciliation is blocked.');
        seen.add(id);
        rows.push(normalizeOrder(raw));
      }
      if (batch.length < pageLimit) {
        complete = true;
        break;
      }
      // V2 documents orderId as a cursor but does not define response sort order.
      // Continue from the final row without assuming ascending or descending IDs.
      const nextCursor = String(batch[batch.length - 1]?.orderId ?? '').trim();
      if (!/^\d+$/.test(nextCursor) || nextCursor === cursor) {
        throw new Error('TOOBIT_OPEN_ORDERS_CURSOR_STALLED: Pagination cursor is missing or did not advance; reconciliation is blocked.');
      }
      cursor = nextCursor;
    }
    if (!complete) {
      throw new Error('TOOBIT_OPEN_ORDERS_PAGE_CAP: Open-order pagination reached the 20-page safety cap; completeness is unverified.');
    }
    return rows;
  },
  async getOrderHistory(c, symbol, limit = 50) {
    assertFutures(c);
    const rows = toobitArrayData(await request(c, '/api/v2/futures/history-orders', 'GET', {
      ...(symbol ? { symbol: toobitContractSymbol(symbol) } : {}), category: 'USDT', limit: Math.min(1000, Math.max(1, Math.floor(limit))),
    }, true));
    return rows.map(normalizeOrder);
  },
  async getPositions(c) {
    assertFutures(c);
    const [positionResponse, marketResponse] = await Promise.all([
      request(c, '/api/v1/futures/positions', 'GET', { category: 'USDT' }, true),
      request(c, '/api/v1/exchangeInfo', 'GET'),
    ]);
    const rows = toobitArrayData(positionResponse);
    const marketData = dataOf(marketResponse);
    const contracts = Array.isArray(marketData?.contracts) ? marketData.contracts : [];
    const multiplierBySymbol = new Map<string, number>();
    for (const contract of contracts) {
      const multiplier = Number(contract?.contractMultiplier);
      if (contract?.symbol && Number.isFinite(multiplier) && multiplier > 0) multiplierBySymbol.set(String(contract.symbol).toUpperCase(), multiplier);
    }
    const normalized = rows.map((row: any) => {
      const multiplier = multiplierBySymbol.get(String(row?.symbol || '').toUpperCase());
      if (multiplier === undefined) throw new Error('Toobit contract metadata is missing a valid multiplier for an open position.');
      return normalizePosition(row, multiplier);
    });
    return { accountType: 'FUTURES', exchange: 'toobit', positions: normalized };
  },
  async getProtectionOrders(c, symbol) {
    assertFutures(c);
    const [plan, tpSl, marketResponse] = await Promise.all([
      fetchOpenAlgoOrders(c, symbol, 'STOP'),
      fetchOpenAlgoOrders(c, symbol, 'STOP_PROFIT_LOSS'),
      request(c, '/api/v1/exchangeInfo', 'GET'),
    ]);
    const marketData = dataOf(marketResponse);
    const contracts = Array.isArray(marketData?.contracts) ? marketData.contracts : [];
    const multipliers = new Map<string, number>();
    for (const item of contracts) {
      const value = Number(item?.contractMultiplier);
      if (item?.symbol && Number.isFinite(value) && value > 0) multipliers.set(normalizeToobitSymbol(item.symbol), value);
    }
    const all = [...plan.rows, ...tpSl.rows].map(row => {
      const multiplier = multipliers.get(String(row.symbol).toUpperCase());
      if (multiplier === undefined) throw new Error('Toobit protection contract multiplier is missing; coverage cannot be reconciled.');
      const contractsQty = Number(row.origQty ?? 0);
      if (!Number.isFinite(contractsQty) || contractsQty < 0) throw new Error('Toobit protection quantity is invalid.');
      const stopCategory = String(row.stopCategory || '').toUpperCase();
      const stopOrderType = String(row.stopOrderType || '').toUpperCase();
      const isPositionTpSl = stopCategory === 'STOP_PROFIT_LOSS';
      const rawType = String(row.type || '').toUpperCase();
      const marketExecution = rawType === 'STOP_PROFIT_LOSS_MARKET';
      const limitExecution = rawType === 'STOP_PROFIT_LOSS';
      // Preserve the actual post-trigger execution method. Mapping every fixed
      // TP/SL row to MARKET can make reconciliation report a limit stop as a
      // market stop and conceal the configured execution semantics.
      const normalizedType = isPositionTpSl && stopOrderType === 'STOP_LOSS' && marketExecution
        ? 'STOP_MARKET'
        : isPositionTpSl && stopOrderType === 'STOP_LOSS' && limitExecution
          ? 'STOP_LOSS_LIMIT'
          : isPositionTpSl && stopOrderType === 'TAKE_PROFIT' && marketExecution
            ? 'TAKE_PROFIT_MARKET'
            : isPositionTpSl && stopOrderType === 'TAKE_PROFIT' && limitExecution
              ? 'TAKE_PROFIT_LIMIT'
              : rawType;
      const isFullPosition = isPositionTpSl && contractsQty === 0;
      const rawStatus = String(row.status || '').toUpperCase();
      return {
        ...row,
        type: normalizedType,
        reduceOnly: isPositionTpSl || row.reduceOnly === true,
        closePosition: isFullPosition || row.closePosition === true,
        contractMultiplier: multiplier,
        baseQuantity: contractsQty === 0 ? null : contractsQty * multiplier,
        quantityUnit: 'BASE_ASSET',
        status: rawStatus === 'ORDER_NEW' ? 'NEW' : rawStatus,
      };
    });
    return { orders: all, complete: plan.complete && tpSl.complete,
      blockers: [...plan.blockers, ...tpSl.blockers], pagesScanned: plan.pagesScanned + tpSl.pagesScanned,
      source: 'TOOBIT_V2_OPEN_ALGO_ORDERS' };
  },
  async getProtectionOrderLifecycle(c, symbol, algoOrderId) {
    assertFutures(c);
    const requestedId = String(algoOrderId || '').trim();
    if (!/^\d+$/.test(requestedId) || BigInt(requestedId) <= 0n || BigInt(requestedId) > 9223372036854775807n) {
      throw new Error('Toobit protection lifecycle requires a positive signed 64-bit algo order ID.');
    }
    const algo = dataOf(await request(c, '/api/v2/futures/algo-order', 'GET', {
      orderId: requestedId, category: 'USDT',
    }, true));
    if (!algo || String(algo.orderId ?? '') !== requestedId) {
      return { complete: false, state: 'RECONCILIATION_REQUIRED', blockers: ['Toobit did not return the exact requested algo order snapshot.'], algoOrder: algo ?? null };
    }
    const expectedSymbol = normalizeToobitSymbol(symbol);
    if (normalizeToobitSymbol(algo.symbol) !== expectedSymbol) {
      return { complete: false, state: 'RECONCILIATION_REQUIRED', blockers: ['Toobit algo order symbol does not match the requested symbol.'], algoOrder: algo };
    }
    const algoStatus = String(algo.status || '').toUpperCase();
    if (algoStatus !== 'ORDER_FILLED') {
      const knownNonTriggered = ['ORDER_NEW', 'ORDER_CANCELED', 'ORDER_REJECTED', 'ORDER_FAILED'];
      if (!knownNonTriggered.includes(algoStatus)) {
        return { complete: false, state: 'RECONCILIATION_REQUIRED', triggered: false, algoOrder: algo,
          executionOrder: null, positionSnapshot: null, fills: null,
          blockers: ['Toobit returned an unrecognized or non-effective algo status; protection state is not certified.'] };
      }
      return { complete: true, state: algoStatus, triggered: false, algoOrder: algo,
        executionOrder: null, positionSnapshot: null, fills: null, blockers: [] };
    }

    // ORDER_FILLED means the conditional order triggered; it does not mean its
    // resulting regular order filled. Resolve the separate execution order ID.
    const triggerSnapshot = dataOf(await request(c, '/api/v1/futures/order', 'GET', {
      type: 'STOP', orderId: requestedId, category: 'USDT',
    }, true));
    const executionId = String(triggerSnapshot?.executedOrderId ?? '').trim();
    if (!/^\d+$/.test(executionId) || BigInt(executionId) <= 0n || BigInt(executionId) > 9223372036854775807n) {
      return { complete: false, state: 'RECONCILIATION_REQUIRED', triggered: true, algoOrder: algo,
        executionOrder: null, positionSnapshot: null, fills: null,
        blockers: ['Triggered Toobit algo order has no valid nonzero executedOrderId; execution cannot be inferred.'] };
    }

    const executionRaw = dataOf(await request(c, '/api/v2/futures/order', 'GET', {
      orderId: executionId, category: 'USDT',
    }, true));
    if (!executionRaw || String(executionRaw.orderId ?? '') !== executionId) {
      return { complete: false, state: 'RECONCILIATION_REQUIRED', triggered: true, algoOrder: algo,
        executionOrder: executionRaw ?? null, positionSnapshot: null, fills: null,
        blockers: ['Toobit did not return the exact regular execution-order snapshot.'] };
    }
    const exchangeInfo = dataOf(await request(c, '/api/v1/exchangeInfo', 'GET'));
    const contract = Array.isArray(exchangeInfo?.contracts)
      ? exchangeInfo.contracts.find((row: any) => String(row?.symbol || '').toUpperCase() === toobitContractSymbol(symbol))
      : undefined;
    const multiplierText = String(contract?.contractMultiplier ?? '').trim();
    const multiplier = Number(multiplierText);
    if (!/^\d+(?:\.\d+)?$/.test(multiplierText) || !Number.isFinite(multiplier) || multiplier <= 0) {
      return { complete: false, state: 'RECONCILIATION_REQUIRED', triggered: true, algoOrder: algo,
        executionOrder: executionRaw, positionSnapshot: null, fills: null,
        blockers: ['Toobit contract multiplier is unavailable for the triggered execution order.'] };
    }
    if (executionRaw.contractMultiplier !== undefined &&
        Number(executionRaw.contractMultiplier) !== multiplier) {
      return { complete: false, state: 'RECONCILIATION_REQUIRED', triggered: true, algoOrder: algo,
        executionOrder: executionRaw, positionSnapshot: null, fills: null,
        blockers: ['Execution-order contract multiplier conflicts with current exchange contract metadata.'] };
    }
    const executionStatus = String(executionRaw.status || '').toUpperCase();
    const knownExecutionStatuses = ['NEW', 'ORDER_NEW', 'PARTIALLY_FILLED', 'FILLED', 'ORDER_FILLED',
      'CANCELED', 'ORDER_CANCELED', 'REJECTED', 'ORDER_REJECTED', 'EXPIRED', 'ORDER_EXPIRED'];
    if (!knownExecutionStatuses.includes(executionStatus)) {
      return { complete: false, state: 'RECONCILIATION_REQUIRED', triggered: true, algoOrder: algo,
        executionOrder: executionRaw, positionSnapshot: null, fills: null,
        blockers: ['Toobit returned an unknown regular execution-order status; lifecycle cannot be certified.'] };
    }
    const rawExecutedQty = executionRaw.executedQty ?? executionRaw.executeQty;
    let executedQtyCanonical: string;
    try {
      executedQtyCanonical = canonicalDecimal(rawExecutedQty);
    } catch (error) {
      return { complete: false, state: 'RECONCILIATION_REQUIRED', triggered: true, algoOrder: algo,
        executionOrder: executionRaw, positionSnapshot: null, fills: null,
        blockers: [error instanceof Error ? error.message : 'Toobit execution quantity is unavailable.'] };
    }
    const executionOrder = normalizeOrder({ ...executionRaw, executedQty: executedQtyCanonical, contractMultiplier: multiplierText });
    if (normalizeToobitSymbol(executionOrder.symbol) !== expectedSymbol ||
        String(executionOrder.side || '').toUpperCase() !== String(algo.side || '').toUpperCase() ||
        String(executionOrder.positionSide || '').toUpperCase() !== String(algo.positionSide || '').toUpperCase()) {
      return { complete: false, state: 'RECONCILIATION_REQUIRED', triggered: true, algoOrder: algo,
        executionOrder, positionSnapshot: null, fills: null,
        blockers: ['Triggered execution order symbol, side, or positionSide does not match its algo order.'] };
    }

    const [positionsResult, fills] = await Promise.all([
      this.getPositions(c),
      Number(executionOrder.executedContracts) > 0
        ? this.getOrderTrades(c, symbol, executionId)
        : Promise.resolve({ rows: [], complete: true, blockers: [] }),
    ]);
    const positions = Array.isArray(positionsResult?.positions) ? positionsResult.positions : null;
    if (!positions) {
      return { complete: false, state: 'RECONCILIATION_REQUIRED', triggered: true, algoOrder: algo,
        executionOrder, positionSnapshot: null, fills,
        blockers: ['Toobit positions response is not a verified array.'] };
    }
    const positionSnapshot = positions.find((row: any) =>
      normalizeToobitSymbol(row?.symbol) === expectedSymbol &&
      String(row?.positionSide || '').toUpperCase() === String(algo.positionSide || '').toUpperCase());
    let positionQuantityCanonical: string | null = null;
    if (positionSnapshot) {
      try {
        positionQuantityCanonical = canonicalDecimal(positionSnapshot.position);
      } catch {
        positionQuantityCanonical = null;
      }
    }
    if (!positionSnapshot || positionQuantityCanonical === null ||
        !Number.isFinite(Number(positionSnapshot.contractQuantity))) {
      return { complete: false, state: 'RECONCILIATION_REQUIRED', triggered: true, algoOrder: algo,
        executionOrder, positionSnapshot: positionSnapshot ?? null, fills,
        blockers: ['Toobit did not return an explicit matching position row with a valid numeric quantity; absence or malformed quantity is not proof of a flat position.'] };
    }
    const fillBlockers = Number(executionOrder.executedContracts) > 0
      ? [...(fills?.blockers || []), ...(!fills?.complete ? ['Toobit execution fill history is incomplete.'] : []),
        ...((fills?.rows || []).length === 0 ? ['Execution reports a positive filled quantity but no matching trade fills were found.'] : [])]
      : [];
    if (Number(executionOrder.executedContracts) > 0 && fillBlockers.length === 0) {
      try {
        const filledContracts = sumDecimalStrings((fills?.rows || []).map((row: any) => row.contractQty));
        if (filledContracts !== executedQtyCanonical) {
          fillBlockers.push('Summed Toobit trade fills do not equal the regular execution order executedQty.');
        }
      } catch (error) {
        fillBlockers.push(error instanceof Error ? error.message : 'Toobit fill totals could not be verified.');
      }
    }
    const blockers = [...fillBlockers];
    return { complete: blockers.length === 0, state: blockers.length ? 'RECONCILIATION_REQUIRED' : 'TRIGGERED_EXECUTION_RECONCILED',
      triggered: true, algoOrder: algo, triggerSnapshot, executionOrder, positionSnapshot, fills, blockers };
  },
  async getPositionMode(_c) {
    // The shared interface models Binance's dualSidePosition flag. Toobit exposes
    // different position semantics; never misreport those as Binance one-way mode.
    throw new Error('Toobit position mode is not represented by the shared Binance dualSidePosition contract; live execution is blocked pending a native position-mode contract.');
  },
  async createOrder(_c, _input) {
    throw new Error('TOOBIT_LIVE_EXECUTION_DISABLED: contract-multiplier sizing, precision/step validation, native SL/TP coverage and lifecycle reconciliation must pass certification before order submission is enabled.');
  },
  async cancelOrder(_c, _symbol, _orderId, _clientOrderId) {
    throw new Error('TOOBIT_LIVE_EXECUTION_DISABLED: TOOBIT_LIVE_TRADING_DISABLED: Toobit is read-only; order cancellation is not enabled.');
  },
  async getOrderStatus(c, _symbol, orderId, clientOrderId) {
    assertFutures(c);
    if (!orderId && !clientOrderId) throw new Error('orderId or clientOrderId is required.');
    const data = dataOf(await request(c, '/api/v2/futures/order', 'GET', {
      ...(orderId ? { orderId } : { origClientOrderId: clientOrderId }), category: 'USDT',
    }, true));
    return normalizeOrder(data);
  },
  async getOrderTrades(c, symbol, orderId) {
    assertFutures(c);
    if (!orderId) throw new Error('orderId is required for Toobit fill reconciliation.');
    const contract = toobitContractSymbol(symbol);
    const marketResponse = await request(c, '/api/v1/exchangeInfo', 'GET');
    const marketData = dataOf(marketResponse);
    const contractRow = (Array.isArray(marketData?.contracts) ? marketData.contracts : [])
      .find((item: any) => String(item?.symbol || '').toUpperCase() === contract);
    const multiplierText = String(contractRow?.contractMultiplier ?? '').trim();
    const multiplier = Number(multiplierText);
    if (!Number.isFinite(multiplier) || multiplier <= 0 || !/^\d+(?:\.\d+)?$/.test(multiplierText)) {
      throw new Error('Toobit contract multiplier is unavailable or malformed; fill quantities cannot be normalized safely.');
    }
    const rows: any[] = [];
    const seen = new Set<string>();
    const blockers: string[] = [];
    const pageLimit = 1000;
    const maxPages = 20;
    let cursor: string | undefined;
    let complete = false;
    let pagesScanned = 0;
    for (let page = 0; page < maxPages; page++) {
      pagesScanned++;
      const response = await request(c, '/api/v2/futures/user-trades', 'GET', {
        symbol: contract, category: 'USDT', limit: pageLimit, ...(cursor ? { fromId: cursor } : {}),
      }, true);
      const batch = toobitArrayData(response);
      if (batch.length > pageLimit) { blockers.push('Toobit returned more rows than the requested page limit.'); break; }
      if (batch.length === 0) { complete = true; break; }
      let previous: bigint | null = null;
      let minId: bigint | null = null;
      for (const raw of batch) {
        const idText = String(raw?.id ?? '').trim();
        if (!/^\d+$/.test(idText)) { blockers.push('Toobit trade row has a missing or invalid 64-bit trade id.'); continue; }
        const id = BigInt(idText);
        if (id > 9223372036854775807n) { blockers.push('Toobit trade ID exceeds the supported signed 64-bit range.'); continue; }
        if (cursor !== undefined && id >= BigInt(cursor)) {
          blockers.push('Toobit trade IDs did not move strictly below the prior-page cursor; pagination completeness is unverified.');
          continue;
        }
        if (seen.has(idText)) { blockers.push('Toobit fill pagination returned a duplicate trade id.'); continue; }
        if (previous !== null && id >= previous) blockers.push('Toobit trade IDs are not strictly descending within a page.');
        previous = id;
        if (minId === null || id < minId) minId = id;
        seen.add(idText);
        if (String(raw?.orderId ?? '') === String(orderId)) {
          let normalizedQty: string;
          try {
            normalizedQty = multiplyDecimalStrings(raw?.qty, multiplierText);
          } catch (error) {
            blockers.push(error instanceof Error ? error.message : 'Toobit fill quantity is invalid.');
            continue;
          }
          rows.push({
            ...raw,
            id: idText,
            orderId: String(raw.orderId),
            contractQty: String(raw.qty),
            qty: normalizedQty,
            contractMultiplier: multiplier,
            quantityUnit: 'BASE_ASSET',
            commission: raw.commission,
            commissionAsset: raw.commissionAsset,
            realizedPnl: raw.realizedPnl,
          });
        }
      }
      if (blockers.length) break;
      if (batch.length < pageLimit) { complete = true; break; }
      if (minId === null) { blockers.push('Toobit fill page did not provide a usable pagination cursor.'); break; }
      const nextCursor = minId.toString();
      if (cursor !== undefined && BigInt(nextCursor) >= BigInt(cursor)) {
        blockers.push('Toobit fill pagination cursor did not move strictly backward.');
        break;
      }
      cursor = nextCursor;
    }
    if (!complete && blockers.length === 0) blockers.push('Toobit fill history reached the 20-page safety cap; completeness is unverified.');
    return { rows, complete, blockers, pagesScanned, source: 'TOOBIT_V2_USER_TRADES' };
  }
};

export default adapter;
