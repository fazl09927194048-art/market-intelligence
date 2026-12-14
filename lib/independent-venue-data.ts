import type { Candle } from './market-advanced';

export type IndependentVenue = 'coinbase' | 'kraken' | 'bybit' | 'okx';
export type IndependentVenueSnapshot = {
  candles: Candle[];
  source: string;
  providerId: IndependentVenue;
  observedAt: number | null;
  receivedAt: number;
  status: 'healthy' | 'degraded' | 'down';
  warning?: string;
};

const TIMEOUT_MS = 4_500;
const CACHE_TTL_MS = 10_000;
const snapshotCache = new Map<string, { at: number; value: Record<IndependentVenue, IndependentVenueSnapshot> }>();
const snapshotInFlight = new Map<string, Promise<Record<IndependentVenue, IndependentVenueSnapshot>>>();
const GRANULARITY: Record<string, { coinbase: number; kraken: number; bybit: string; okx: string }> = {
  '1m': { coinbase: 60, kraken: 1, bybit: '1', okx: '1m' },
  '5m': { coinbase: 300, kraken: 5, bybit: '5', okx: '5m' },
  '15m': { coinbase: 900, kraken: 15, bybit: '15', okx: '15m' },
  '1h': { coinbase: 3600, kraken: 60, bybit: '60', okx: '1H' },
  '1d': { coinbase: 86400, kraken: 1440, bybit: 'D', okx: '1D' },
};

export function hasIndependentVenueDataRights(provider: IndependentVenue, env: Record<string, string | undefined> = process.env): boolean {
  const names: Record<IndependentVenue, string> = {
    coinbase: 'DRO_COINBASE_AI_AND_EXTERNAL_DISPLAY_LICENSE_REFERENCE',
    kraken: 'DRO_KRAKEN_COMMERCIAL_MARKET_DATA_PERMISSION_REFERENCE',
    bybit: 'DRO_BYBIT_COMMERCIAL_MARKET_DATA_PERMISSION_REFERENCE',
    okx: 'DRO_OKX_COMMERCIAL_MARKET_DATA_PERMISSION_REFERENCE',
  };
  const reference = env[names[provider]];
  // This is an operator attestation pointer only, not proof or a grant of rights.
  // Production operators must verify the executed agreement covers AI processing and intended display.
  return typeof reference === 'string' && /^https:\/\//i.test(reference.trim());
}

function number(value: unknown): number | null {
  const parsed = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function safeSymbol(value: string): string {
  return value.toUpperCase().replace(/[^A-Z0-9]/g, '');
}

function coinbaseProduct(symbol: string): string | null {
  const normalized = safeSymbol(symbol);
  if (!normalized.endsWith('USDT')) return null;
  const base = normalized.slice(0, -4);
  if (!base || base.length > 12) return null;
  return base + '-USD';
}

function krakenPair(symbol: string): string | null {
  const normalized = safeSymbol(symbol);
  if (!normalized.endsWith('USDT')) return null;
  const base = normalized.slice(0, -4);
  if (!base || base.length > 12) return null;
  return (base === 'BTC' ? 'XBT' : base) + 'USD';
}

function validCandle(openTime: number, open: number, high: number, low: number, close: number, volume: number, intervalMs: number, now: number): Candle | null {
  const closeTime = openTime + intervalMs - 1;
  if (!Number.isSafeInteger(openTime) || openTime < 0 || closeTime > now) return null;
  if (![open, high, low, close, volume].every(Number.isFinite)) return null;
  if (open <= 0 || high <= 0 || low <= 0 || close <= 0 || volume < 0) return null;
  if (high < Math.max(open, close) || low > Math.min(open, close) || high < low) return null;
  return { openTime, open, high, low, close, volume, closeTime };
}

/** Coinbase Exchange candle rows: [time(seconds), low, high, open, close, volume]. */
export function parseCoinbaseCandles(payload: unknown, granularitySeconds: number, nowMs: number): Candle[] {
  if (!Array.isArray(payload) || !Number.isSafeInteger(granularitySeconds) || granularitySeconds <= 0) return [];
  const intervalMs = granularitySeconds * 1000;
  return payload.flatMap((row): Candle[] => {
    if (!Array.isArray(row) || row.length < 6) return [];
    const [seconds, low, high, open, close, volume] = row.map(number);
    if ([seconds, low, high, open, close, volume].some(value => value === null)) return [];
    const candle = validCandle((seconds as number) * 1000, open as number, high as number, low as number, close as number, volume as number, intervalMs, nowMs);
    return candle ? [candle] : [];
  }).sort((a, b) => a.openTime - b.openTime);
}

/** Kraken OHLC rows: [time(seconds), open, high, low, close, vwap, volume, count]. */
export function parseKrakenCandles(payload: unknown, intervalMinutes: number, nowMs: number): Candle[] {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload) || !Number.isSafeInteger(intervalMinutes) || intervalMinutes <= 0) return [];
  const envelope = payload as Record<string, unknown>;
  const result = envelope.result && typeof envelope.result === 'object' && !Array.isArray(envelope.result)
    ? envelope.result as Record<string, unknown>
    : envelope;
  const key = Object.keys(result).find(name => name !== 'last' && name !== 'error');
  const rows = key ? result[key] : null;
  if (!Array.isArray(rows) || rows.length < 2) return [];
  const intervalMs = intervalMinutes * 60_000;
  // Kraken's final OHLC row is the still-forming interval; never use it as closed evidence.
  return rows.slice(0, -1).flatMap((row): Candle[] => {
    if (!Array.isArray(row) || row.length < 8) return [];
    const [seconds, open, high, low, close, , volume] = row.map(number);
    if ([seconds, open, high, low, close, volume].some(value => value === null)) return [];
    const candle = validCandle((seconds as number) * 1000, open as number, high as number, low as number, close as number, volume as number, intervalMs, nowMs);
    return candle ? [candle] : [];
  }).sort((a, b) => a.openTime - b.openTime);
}


const INTERVAL_MS: Record<string, number> = { '1m': 60_000, '5m': 300_000, '15m': 900_000, '1h': 3_600_000, '1d': 86_400_000 };
function parseVenueRows(rows: unknown, intervalMs: number, nowMs: number, order: 'newest-first'|'oldest-first', confirmIndex?: number): Candle[] {
  if (!Array.isArray(rows)) return [];
  const source = order === 'newest-first' ? [...rows].reverse() : rows;
  return source.flatMap((row): Candle[] => {
    if (!Array.isArray(row) || row.length < 6) return [];
    if (confirmIndex !== undefined && String(row[confirmIndex]) !== '1') return [];
    const [ts, open, high, low, close, volume] = row.map(number);
    if ([ts, open, high, low, close, volume].some(v => v === null)) return [];
    const candle = validCandle(ts as number, open as number, high as number, low as number, close as number, volume as number, intervalMs, nowMs);
    return candle ? [candle] : [];
  }).sort((a,b)=>a.openTime-b.openTime);
}
/** Bybit V5 spot kline: [start, open, high, low, close, volume, turnover]. */
export function parseBybitCandles(payload: unknown, intervalMs: number, nowMs: number): Candle[] {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return [];
  const root=payload as Record<string,unknown>, result=root.result as Record<string,unknown>|undefined;
  if (root.retCode!==0 || !result) return [];
  return parseVenueRows(result.list,intervalMs,nowMs,'newest-first');
}
/** OKX spot candle: [ts, open, high, low, close, vol, volCcy, volCcyQuote, confirm]. */
export function parseOkxCandles(payload: unknown, intervalMs: number, nowMs: number): Candle[] {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return [];
  const root=payload as Record<string,unknown>;
  if (root.code!=='0') return [];
  return parseVenueRows(root.data,intervalMs,nowMs,'newest-first',8);
}

async function requestJson(url: string): Promise<unknown> {
  const response = await fetch(url, {
    cache: 'no-store',
    signal: AbortSignal.timeout(TIMEOUT_MS),
    headers: { accept: 'application/json' },
  });
  if (!response.ok) throw new Error('HTTP ' + response.status);
  return response.json();
}

async function loadCoinbase(symbol: string, granularity: number, now: number): Promise<IndependentVenueSnapshot> {
  const receivedAt = Date.now();
  if (!hasIndependentVenueDataRights('coinbase')) return { candles: [], source: 'coinbase-exchange-candles', providerId: 'coinbase', observedAt: null, receivedAt, status: 'down', warning: 'Disabled: explicit permission for AI processing, derived analytics and external display is not configured.' };
  const product = coinbaseProduct(symbol);
  if (!product) return { candles: [], source: 'coinbase-exchange-candles', providerId: 'coinbase', observedAt: null, receivedAt, status: 'down', warning: 'Unsupported quote asset for Coinbase USD reference feed.' };
  try {
    const payload = await requestJson('https://api.exchange.coinbase.com/products/' + encodeURIComponent(product) + '/candles?granularity=' + granularity);
    const candles = parseCoinbaseCandles(payload, granularity, now);
    const latest = candles[candles.length - 1];
    if (!latest) throw new Error('No valid closed candles returned.');
    return { candles, source: 'coinbase-exchange-candles', providerId: 'coinbase', observedAt: latest.closeTime, receivedAt: Date.now(), status: 'healthy' };
  } catch (error) {
    return { candles: [], source: 'coinbase-exchange-candles', providerId: 'coinbase', observedAt: null, receivedAt: Date.now(), status: 'down', warning: error instanceof Error ? error.message : 'Unknown Coinbase feed error.' };
  }
}

async function loadKraken(symbol: string, interval: number, now: number): Promise<IndependentVenueSnapshot> {
  const receivedAt = Date.now();
  if (!hasIndependentVenueDataRights('kraken')) return { candles: [], source: 'kraken-spot-ohlc', providerId: 'kraken', observedAt: null, receivedAt, status: 'down', warning: 'Disabled: explicit commercial market-data permission is not configured.' };
  const pair = krakenPair(symbol);
  if (!pair) return { candles: [], source: 'kraken-spot-ohlc', providerId: 'kraken', observedAt: null, receivedAt, status: 'down', warning: 'Unsupported quote asset for Kraken USD reference feed.' };
  try {
    const payload = await requestJson('https://api.kraken.com/0/public/OHLC?pair=' + encodeURIComponent(pair) + '&interval=' + interval);
    if (payload && typeof payload === 'object' && !Array.isArray(payload)) {
      const errors = (payload as Record<string, unknown>).error;
      if (Array.isArray(errors) && errors.length) throw new Error('Kraken API: ' + errors.join(', '));
    }
    const candles = parseKrakenCandles(payload, interval, now);
    const latest = candles[candles.length - 1];
    if (!latest) throw new Error('No valid closed candles returned.');
    return { candles, source: 'kraken-spot-ohlc', providerId: 'kraken', observedAt: latest.closeTime, receivedAt: Date.now(), status: 'healthy' };
  } catch (error) {
    return { candles: [], source: 'kraken-spot-ohlc', providerId: 'kraken', observedAt: null, receivedAt: Date.now(), status: 'down', warning: error instanceof Error ? error.message : 'Unknown Kraken feed error.' };
  }
}


async function loadBybit(symbol: string, interval: string, now: number): Promise<IndependentVenueSnapshot> {
 const receivedAt=Date.now(), source='bybit-v5-spot-kline';
 if(!hasIndependentVenueDataRights('bybit'))return{candles:[],source,providerId:'bybit',observedAt:null,receivedAt,status:'down',warning:'Disabled: written commercial/AI market-data permission reference is not configured.'};
 try{const ms=INTERVAL_MS[Object.keys(GRANULARITY).find(k=>GRANULARITY[k].bybit===interval)??''];if(!ms)throw new Error('Unsupported Bybit interval.');const payload=await requestJson('https://api.bybit.com/v5/market/kline?category=spot&symbol='+encodeURIComponent(safeSymbol(symbol))+'&interval='+encodeURIComponent(interval)+'&limit=200');const candles=parseBybitCandles(payload,ms,now),latest=candles[candles.length-1];if(!latest)throw new Error('No valid closed Bybit candles returned.');return{candles,source,providerId:'bybit',observedAt:latest.closeTime,receivedAt:Date.now(),status:'healthy'};}catch(error){return{candles:[],source,providerId:'bybit',observedAt:null,receivedAt:Date.now(),status:'down',warning:error instanceof Error?error.message:'Unknown Bybit feed error.'};}
}
async function loadOkx(symbol: string, bar: string, now: number): Promise<IndependentVenueSnapshot> {
 const receivedAt=Date.now(), source='okx-v5-spot-candles';
 if(!hasIndependentVenueDataRights('okx'))return{candles:[],source,providerId:'okx',observedAt:null,receivedAt,status:'down',warning:'Disabled: written commercial/AI market-data permission reference is not configured.'};
 const normalized=safeSymbol(symbol);if(!normalized.endsWith('USDT'))return{candles:[],source,providerId:'okx',observedAt:null,receivedAt,status:'down',warning:'Unsupported quote asset for OKX USDT reference feed.'};
 const base=normalized.slice(0,-4),instId=base+'-USDT';
 try{const ms=INTERVAL_MS[Object.keys(GRANULARITY).find(k=>GRANULARITY[k].okx===bar)??''];if(!ms)throw new Error('Unsupported OKX interval.');const payload=await requestJson('https://www.okx.com/api/v5/market/candles?instId='+encodeURIComponent(instId)+'&bar='+encodeURIComponent(bar)+'&limit=200');const candles=parseOkxCandles(payload,ms,now),latest=candles[candles.length-1];if(!latest)throw new Error('No confirmed OKX candles returned.');return{candles,source,providerId:'okx',observedAt:latest.closeTime,receivedAt:Date.now(),status:'healthy'};}catch(error){return{candles:[],source,providerId:'okx',observedAt:null,receivedAt:Date.now(),status:'down',warning:error instanceof Error?error.message:'Unknown OKX feed error.'};}
}

/**
 * Fetches independent venue candles for cross-venue validation only.
 * These USD-quoted Spot observations are never substituted for Futures execution prices.
 */
export async function getIndependentVenueSnapshots(symbol: string, timeframe: string, nowMs = Date.now()): Promise<{
  coinbase: IndependentVenueSnapshot;
  kraken: IndependentVenueSnapshot;
}> {
  const cacheKey = safeSymbol(symbol) + ':' + timeframe;
  const cached = snapshotCache.get(cacheKey);
  if (cached && Date.now() - cached.at < CACHE_TTL_MS) return cached.value;
  const pending = snapshotInFlight.get(cacheKey);
  if (pending) return pending;
  const request = loadIndependentSnapshots(symbol, timeframe, nowMs).then(value => {
    snapshotCache.set(cacheKey, { at: Date.now(), value });
    if (snapshotCache.size > 64) {
      const oldest = [...snapshotCache.entries()].sort((a, b) => a[1].at - b[1].at)[0];
      if (oldest) snapshotCache.delete(oldest[0]);
    }
    return value;
  }).finally(() => snapshotInFlight.delete(cacheKey));
  snapshotInFlight.set(cacheKey, request);
  return request;
}

async function loadIndependentSnapshots(symbol: string, timeframe: string, nowMs: number): Promise<{
  coinbase: IndependentVenueSnapshot;
  kraken: IndependentVenueSnapshot;
}> {
  const granularity = GRANULARITY[timeframe];
  if (!granularity) {
    const failed = (providerId: IndependentVenue, source: string): IndependentVenueSnapshot => ({
      candles: [], source, providerId, observedAt: null, receivedAt: Date.now(), status: 'down',
      warning: 'Unsupported timeframe for independent venue validation.',
    });
    return {
      coinbase: failed('coinbase', 'coinbase-exchange-candles'),
      kraken: failed('kraken', 'kraken-spot-ohlc'),
      bybit: failed('bybit', 'bybit-v5-spot-kline'),
      okx: failed('okx', 'okx-v5-spot-candles'),
    };
  }
  const [coinbase, kraken, bybit, okx] = await Promise.all([
    loadCoinbase(symbol, granularity.coinbase, nowMs),
    loadKraken(symbol, granularity.kraken, nowMs),
    loadBybit(symbol, granularity.bybit, nowMs),
    loadOkx(symbol, granularity.okx, nowMs),
  ]);
  return { coinbase, kraken, bybit, okx };
}
