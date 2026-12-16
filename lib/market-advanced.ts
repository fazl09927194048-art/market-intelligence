import { assessFuturesCandleFreshness } from './futures-candle-freshness';
import { validateFuturesKlineRows, hasContiguousFuturesCandles } from './market-feed-validation';
import { getIndependentVenueSnapshots } from './independent-venue-data';
export type Candle = {
  openTime: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  closeTime: number;
};

export type OrderBookLevel = { price: number; quantity: number };
export type Trade = { id: number; price: number; quantity: number; time: number; isBuyerMaker: boolean };
export type Liquidation = { symbol: string; side: 'BUY' | 'SELL'; price: number; quantity: number; time: number };

export type AdvancedMarketData = {
  independentVenues?: {
    coinbase: import('./independent-venue-data').IndependentVenueSnapshot;
    kraken: import('./independent-venue-data').IndependentVenueSnapshot;
    bybit: import('./independent-venue-data').IndependentVenueSnapshot;
    okx: import('./independent-venue-data').IndependentVenueSnapshot;
  };


  symbol: string;
  spot: {
    price: number | null;
    candles: Candle[];
    orderBook: { bids: OrderBookLevel[]; asks: OrderBookLevel[]; lastUpdateId: number | null };
    trades: Trade[];
  };
  futures: {
    price: number | null;
    candles: Candle[];
    orderBook: { bids: OrderBookLevel[]; asks: OrderBookLevel[]; lastUpdateId: number | null };
    trades: Trade[];
    fundingRate: number | null;
    fundingTime: number | null;
    openInterest: number | null;
    openInterestTime: number | null;
    liquidations: Liquidation[];
  };
  microstructure: {
    spreadPct: number | null;
    orderBookImbalance: number | null;
    buyNotional: number;
    sellNotional: number;
    deltaNotional: number;
    tradeCount: number;
    liquidationBuyNotional: number;
    liquidationSellNotional: number;
    liquidationNetNotional: number;
  };
  derivatives: { basisPct: number | null };
  sourceHealth: Record<string, 'healthy' | 'degraded' | 'down'>;
  warnings: string[];
  fetchedAt: string;
};


export type SynchronizedFuturesDepth = {
  symbol: string;
  healthy: boolean;
  status: string;
  lastUpdateId: number | null;
  lastReceivedAtMs: number | null;
  bids: OrderBookLevel[];
  asks: OrderBookLevel[];
};

export function applySynchronizedFuturesDepth(
  data: AdvancedMarketData,
  depth: SynchronizedFuturesDepth | null,
  nowMs = Date.now(),
): AdvancedMarketData {
  if (!depth || !depth.healthy || depth.status !== 'synchronized' ||
      depth.symbol.trim().toUpperCase() !== data.symbol.trim().toUpperCase() ||
      !Number.isSafeInteger(depth.lastUpdateId) || (depth.lastUpdateId as number) < 0 ||
      !Number.isSafeInteger(depth.lastReceivedAtMs) ||
      (depth.lastReceivedAtMs as number) <= 0 ||
      nowMs < (depth.lastReceivedAtMs as number) ||
      nowMs - (depth.lastReceivedAtMs as number) > 5_000 ||
      !Array.isArray(depth.bids) || !Array.isArray(depth.asks) ||
      !depth.bids.length || !depth.asks.length) return data;

  const bids = depth.bids.map(level => ({ price: level.price, quantity: level.quantity }));
  const asks = depth.asks.map(level => ({ price: level.price, quantity: level.quantity }));
  const validSide = (levels: OrderBookLevel[], bid: boolean) => levels.every((level, index) =>
    Number.isFinite(level.price) && level.price > 0 &&
    Number.isFinite(level.quantity) && level.quantity > 0 &&
    (index === 0 || (bid ? levels[index - 1].price >= level.price : levels[index - 1].price <= level.price))
  );
  if (!validSide(bids, true) || !validSide(asks, false) || bids[0].price >= asks[0].price) return data;

  const bidNotional = bids.reduce((sum, level) => sum + level.price * level.quantity, 0);
  const askNotional = asks.reduce((sum, level) => sum + level.price * level.quantity, 0);
  const totalNotional = bidNotional + askNotional;
  const spreadPct = ((asks[0].price - bids[0].price) / bids[0].price) * 100;
  const orderBookImbalance = totalNotional > 0 ? (bidNotional - askNotional) / totalNotional : null;
  if (!Number.isFinite(spreadPct) || spreadPct < 0 ||
      (orderBookImbalance !== null && !Number.isFinite(orderBookImbalance))) return data;

  return {
    ...data,
    futures: {
      ...data.futures,
      orderBook: { bids, asks, lastUpdateId: depth.lastUpdateId },
    },
    microstructure: {
      ...data.microstructure,
      spreadPct,
      orderBookImbalance,
    },
    sourceHealth: { ...data.sourceHealth, 'Binance Futures Depth Stream': 'healthy' },
    warnings: data.warnings.filter(warning => !warning.includes('Futures depth stream')),
  };
}

/** Keep Futures microstructure isolated: Spot is exposed separately and is never silently substituted. */
export function selectPrimaryMicrostructure(data: Pick<AdvancedMarketData, 'spot' | 'futures'>) {
  const orderBook = data.futures.orderBook;
  const trades = data.futures.trades;
  return {
    orderBook,
    trades,
    complete: orderBook.bids.length > 0 && orderBook.asks.length > 0 && trades.length > 0,
  };
}

const TIMEOUT = 5000;
const DEFAULT_LIMIT = 100;
const MAX_LIMIT = 500;

async function getJson(url: string): Promise<any> {
  const response = await fetch(url, { cache: 'no-store', signal: AbortSignal.timeout(TIMEOUT), headers: { accept: 'application/json' } });
  if (!response.ok) throw new Error(`${response.status} ${url}`);
  return response.json();
}
function n(value: unknown): number | null { const parsed = typeof value === 'number' ? value : Number(value); return Number.isFinite(parsed) ? parsed : null; }
function positive(value: unknown): number | null { const parsed = n(value); return parsed !== null && parsed >= 0 ? parsed : null; }
export function parseCandleObservation(row: unknown): Candle | null {
  if (!Array.isArray(row) || row.length < 7) return null;
  const values = row.slice(0, 7).map(n); if (values.some(v => v === null)) return null;
  const [openTime, open, high, low, close, volume, closeTime] = values as number[];
  if (!Number.isSafeInteger(openTime) || !Number.isSafeInteger(closeTime) || openTime < 0 || closeTime <= openTime) return null;
  if (open <= 0 || high <= 0 || low <= 0 || close <= 0 || volume < 0) return null;
  // Enforce OHLC invariants so malformed exchange rows cannot contaminate indicators or backtests.
  if (high < Math.max(open, close) || low > Math.min(open, close) || high < low) return null;
  return { openTime, open, high, low, close, volume, closeTime };
}
export function parseOrderBookLevel(row: unknown): OrderBookLevel | null {
  if (!Array.isArray(row) || row.length < 2) return null;
  const price = n(row[0]);
  const quantity = positive(row[1]);
  // REST depth snapshots must contain strictly positive price and size levels.
  return price !== null && price > 0 && quantity !== null && quantity > 0 ? { price, quantity } : null;
}
export function parseOrderBookSnapshot(payload: unknown): { bids: OrderBookLevel[]; asks: OrderBookLevel[]; lastUpdateId: number } {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new Error('Order-book snapshot payload is malformed.');
  }
  const row = payload as Record<string, unknown>;
  const lastUpdateId = n(row.lastUpdateId);
  if (lastUpdateId === null || !Number.isSafeInteger(lastUpdateId) || lastUpdateId < 0 ||
      !Array.isArray(row.bids) || !Array.isArray(row.asks) || row.bids.length === 0 || row.asks.length === 0) {
    throw new Error('Order-book snapshot is missing a valid sequence ID or either side of the book.');
  }
  const bids = row.bids.map(parseOrderBookLevel);
  const asks = row.asks.map(parseOrderBookLevel);
  if (bids.some(level => level === null) || asks.some(level => level === null)) {
    throw new Error('Order-book snapshot contains an invalid price level.');
  }
  const validBids = bids as OrderBookLevel[];
  const validAsks = asks as OrderBookLevel[];
  for (let i = 1; i < validBids.length; i++) {
    if (validBids[i - 1].price < validBids[i].price) throw new Error('Order-book bids are not sorted from highest to lowest.');
  }
  for (let i = 1; i < validAsks.length; i++) {
    if (validAsks[i - 1].price > validAsks[i].price) throw new Error('Order-book asks are not sorted from lowest to highest.');
  }
  if (validBids[0].price >= validAsks[0].price) throw new Error('Order-book snapshot is crossed or locked.');
  return { bids: validBids, asks: validAsks, lastUpdateId };
}
export function parseOpenInterestObservation(payload: unknown): { value: number | null; time: number | null } {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return { value: null, time: null };
  const row = payload as Record<string, unknown>;
  const value = positive(row.openInterest);
  const observedAt = n(row.time);
  return {
    value,
    // Only the exchange-provided event timestamp is an observation time.
    // Never substitute local receipt time for a missing exchange timestamp.
    time: observedAt !== null && observedAt > 0 ? observedAt : null,
  };
}
async function safe<T>(name: string, task: () => Promise<T>, fallback: T, warnings: string[], health: Record<string, 'healthy' | 'degraded' | 'down'>): Promise<T> {
  try { const value = await task(); health[name] = 'healthy'; return value; }
  catch (error) { health[name] = 'down'; warnings.push(`${name} unavailable: ${error instanceof Error ? error.message : 'unknown error'}`); return fallback; }
}

export async function getAdvancedMarketData(rawSymbol = 'BTCUSDT', rawInterval = '1m', rawLimit: number | string = DEFAULT_LIMIT): Promise<AdvancedMarketData> {
  const symbol = rawSymbol.toUpperCase().replace(/[^A-Z0-9]/g, '');
  const interval = /^(1m|3m|5m|15m|30m|1h|2h|4h|6h|8h|12h|1d|3d|1w|1M)$/.test(rawInterval) ? rawInterval : '1m';
  const parsedLimit = Number(rawLimit); const limit = Math.min(MAX_LIMIT, Math.max(1, Number.isFinite(parsedLimit) ? parsedLimit : DEFAULT_LIMIT));
  const spotBase = 'https://api.binance.com/api/v3'; const futuresBase = 'https://fapi.binance.com/fapi/v1';
  const warnings: string[] = []; const sourceHealth: Record<string, 'healthy' | 'degraded' | 'down'> = {};
  let futuresRejectedRows = 0;
  let futuresContinuityValid = true;
  const [spotPrice, spotCandles, orderBook, trades, futuresPrice, futuresCandles, futuresOrderBook, futuresTrades, funding, oi, liquidations, independentVenues] = await Promise.all([
    safe('Binance Spot Price', async () => n((await getJson(`${spotBase}/ticker/price?symbol=${symbol}`))?.price), null, warnings, sourceHealth),
    safe('Binance Spot OHLCV', async () => (await getJson(`${spotBase}/klines?symbol=${symbol}&interval=${interval}&limit=${limit}`)).map(parseCandleObservation).filter(Boolean) as Candle[], [], warnings, sourceHealth),
    safe<{ bids: OrderBookLevel[]; asks: OrderBookLevel[]; lastUpdateId: number | null }>('Binance Spot Order Book', async () => { const data = await getJson(`${spotBase}/depth?symbol=${symbol}&limit=100`); return parseOrderBookSnapshot(data); }, { bids: [], asks: [], lastUpdateId: null }, warnings, sourceHealth),
    safe('Binance Spot Trades', async () => { const rows = await getJson(`${spotBase}/trades?symbol=${symbol}&limit=100`); const result: Trade[] = []; for (const row of Array.isArray(rows) ? rows : []) { const r = row as Record<string, unknown>; const id = n(r.id), price = n(r.price), quantity = n(r.qty), time = n(r.time); if (id === null || price === null || price <= 0 || quantity === null || quantity < 0 || time === null) continue; result.push({ id, price, quantity, time, isBuyerMaker: Boolean(r.isBuyerMaker) }); } return result; }, [], warnings, sourceHealth),
    safe('Binance Futures Price', async () => n((await getJson(`${futuresBase}/ticker/price?symbol=${symbol}`))?.price), null, warnings, sourceHealth),
    safe('Binance Futures OHLCV', async () => {
      const rows = await getJson(`${futuresBase}/klines?symbol=${symbol}&interval=${interval}&limit=${limit}`);
      const validated = validateFuturesKlineRows(rows, interval);
      futuresRejectedRows = validated.rejected;
      futuresContinuityValid = hasContiguousFuturesCandles(validated.candles, interval);
      return futuresContinuityValid ? validated.candles.map(c => ({
        openTime:c.time, open:c.open, high:c.high, low:c.low, close:c.close, volume:c.volume, closeTime:c.closeTime,
      })) : [];
    }, [], warnings, sourceHealth),
    safe<{ bids: OrderBookLevel[]; asks: OrderBookLevel[]; lastUpdateId: number | null }>('Binance Futures Order Book', async () => { const data = await getJson(`${futuresBase}/depth?symbol=${symbol}&limit=100`); return parseOrderBookSnapshot(data); }, { bids: [], asks: [], lastUpdateId: null }, warnings, sourceHealth),
    safe('Binance Futures Trades', async () => { const rows = await getJson(`${futuresBase}/trades?symbol=${symbol}&limit=100`); const result: Trade[] = []; for (const row of Array.isArray(rows) ? rows : []) { const r = row as Record<string, unknown>; const id = n(r.id), price = n(r.price), quantity = n(r.qty), time = n(r.time); if (id === null || price === null || price <= 0 || quantity === null || quantity < 0 || time === null) continue; result.push({ id, price, quantity, time, isBuyerMaker: Boolean(r.isBuyerMaker) }); } return result; }, [], warnings, sourceHealth),
    safe<{ rate: number | null; time: number | null }>('Binance Futures Funding', async () => { const r = await getJson(`${futuresBase}/premiumIndex?symbol=${symbol}`); return { rate: n(r?.lastFundingRate), time: n(r?.nextFundingTime) }; }, { rate: null, time: null }, warnings, sourceHealth),
    safe<{ value: number | null; time: number | null }>('Binance Futures Open Interest', async () => parseOpenInterestObservation(await getJson(`${futuresBase}/openInterest?symbol=${symbol}`)), { value: null, time: null }, warnings, sourceHealth),
    (async () => { sourceHealth['Binance Futures Liquidations'] = 'degraded'; warnings.push('Binance Futures liquidation stream is not connected; liquidation-based evidence is unavailable, not zero.'); return [] as Liquidation[]; })(),
    getIndependentVenueSnapshots(symbol, interval).then(result => {
      sourceHealth['Coinbase Independent OHLCV'] = result.coinbase.status;
      sourceHealth['Kraken Independent OHLCV'] = result.kraken.status;
      sourceHealth['Bybit Independent OHLCV'] = result.bybit.status;
      sourceHealth['OKX Independent OHLCV'] = result.okx.status;
      for (const [name, snapshot] of Object.entries(result)) if (snapshot.warning) warnings.push(name + ' reference feed unavailable: ' + snapshot.warning);
      return result;
    }).catch(error => {
      const message = error instanceof Error ? error.message : 'unknown error';
      warnings.push('Independent venue validation unavailable: ' + message);
      const failed = (providerId: 'coinbase' | 'kraken' | 'bybit' | 'okx', source: string) => ({ candles: [], source, providerId, observedAt: null, receivedAt: Date.now(), status: 'down' as const, warning: message });
      sourceHealth['Coinbase Independent OHLCV'] = 'down';
      sourceHealth['Kraken Independent OHLCV'] = 'down';
      sourceHealth['Bybit Independent OHLCV'] = 'down';
      sourceHealth['OKX Independent OHLCV'] = 'down';
      return { coinbase: failed('coinbase', 'coinbase-exchange-candles'), kraken: failed('kraken', 'kraken-spot-ohlc'), bybit: failed('bybit', 'bybit-v5-spot-kline'), okx: failed('okx', 'okx-v5-spot-candles') };
    }),
  ]);

  if (futuresRejectedRows > 0) {
    sourceHealth['Binance Futures OHLCV'] = 'degraded';
    warnings.push(`Futures OHLCV contained ${futuresRejectedRows} rejected candle row(s); trading signals require a fully validated series.`);
  }
  if (!futuresContinuityValid) {
    sourceHealth['Binance Futures OHLCV'] = 'degraded';
    warnings.push('Futures OHLCV contains a missing or misaligned candle interval; the series was excluded from directional analysis.');
  }
  const futuresFreshness = assessFuturesCandleFreshness(futuresCandles, interval, Date.now());
  const usableFuturesCandles = futuresFreshness.fresh ? futuresCandles : [];
  if (!futuresFreshness.fresh) {
    sourceHealth['Binance Futures OHLCV'] = futuresCandles.length ? 'degraded' : 'down';
    warnings.push(futuresFreshness.reason || 'Futures candle feed is not fresh; stale candles were excluded from analysis.');
  }

  const primaryMicrostructure = selectPrimaryMicrostructure({
    spot: { price: spotPrice, candles: spotCandles, orderBook, trades },
    futures: { price: futuresPrice, candles: usableFuturesCandles, orderBook: futuresOrderBook, trades: futuresTrades, fundingRate: funding.rate, fundingTime: funding.time, openInterest: oi.value, openInterestTime: oi.time, liquidations },
  });
  const activeOrderBook = primaryMicrostructure.orderBook;
  const activeTrades = primaryMicrostructure.trades;
  if (!primaryMicrostructure.complete) warnings.push('Futures order-book/trade-flow coverage is incomplete; Spot data remains available separately and is not substituted into Futures microstructure.');
  const bidTop = activeOrderBook.bids[0]?.price ?? null, askTop = activeOrderBook.asks[0]?.price ?? null;
  const bidDepth = activeOrderBook.bids.reduce((s, x) => s + x.quantity, 0), askDepth = activeOrderBook.asks.reduce((s, x) => s + x.quantity, 0);
  const orderBookImbalance = bidDepth + askDepth > 0 ? (bidDepth - askDepth) / (bidDepth + askDepth) : null;
  const spreadPct = bidTop !== null && askTop !== null && bidTop > 0 ? ((askTop - bidTop) / ((askTop + bidTop) / 2)) * 100 : null;
  const buyNotional = activeTrades.filter(x => !x.isBuyerMaker).reduce((s, x) => s + x.price * x.quantity, 0);
  const sellNotional = activeTrades.filter(x => x.isBuyerMaker).reduce((s, x) => s + x.price * x.quantity, 0);
  const liquidationBuyNotional = liquidations.filter(x => x.side === 'BUY').reduce((s, x) => s + x.price * x.quantity, 0);
  const liquidationSellNotional = liquidations.filter(x => x.side === 'SELL').reduce((s, x) => s + x.price * x.quantity, 0);
  const spotRef = spotPrice ?? null;
  const derivativesBasis = spotRef && spotRef > 0 && futuresPrice !== null ? ((futuresPrice - spotRef) / spotRef) * 100 : null;
  return {
    symbol,
    independentVenues,
    spot: { price: spotPrice, candles: spotCandles, orderBook, trades },
    futures: { price: futuresPrice, candles: usableFuturesCandles, orderBook: futuresOrderBook, trades: futuresTrades, fundingRate: funding.rate, fundingTime: funding.time, openInterest: oi.value, openInterestTime: oi.time, liquidations },
    microstructure: { spreadPct, orderBookImbalance, buyNotional, sellNotional, deltaNotional: buyNotional - sellNotional, tradeCount: activeTrades.length, liquidationBuyNotional, liquidationSellNotional, liquidationNetNotional: liquidationBuyNotional - liquidationSellNotional },
    derivatives: { basisPct: derivativesBasis },
    sourceHealth,
    warnings,
    fetchedAt: new Date().toISOString(),
  };
}
