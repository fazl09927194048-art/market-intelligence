import { Pool } from 'pg';

export type HistoricalFuturesCandle = {
  openTime: number;
  closeTime: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  quoteVolume: number;
  trades: number;
  takerBuyBaseVolume: number;
  takerBuyQuoteVolume: number;
};

export const FUTURES_SOURCE_ID = 'binance-usdm-futures';
const SOURCE_VERSION = 'binance-fapi-klines-v1';
const MAX_CANDLES_PER_INGEST = 10_000;
const PAGE_SIZE = 1_000;
const FETCH_TIMEOUT_MS = 8_000;
const INTERVALS = new Set(['1m','3m','5m','15m','30m','1h','2h','4h','6h','8h','12h','1d','3d','1w','1M']);

let pool: Pool | null = null;
let schemaPromise: Promise<void> | null = null;

function database(): Pool | null {
  if (!process.env.DATABASE_URL) return null;
  if (!pool) pool = new Pool({
    connectionString: process.env.DATABASE_URL,
    max: 3,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 5_000,
    ssl: process.env.DATABASE_SSL === 'false' ? false : { rejectUnauthorized: false },
  });
  return pool;
}

function numeric(value: unknown): number | null {
  if (value === null || value === undefined || (typeof value === 'string' && value.trim() === '')) return null;
  const parsed = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

export function futuresIntervalMs(interval: string): number | null {
  const match = interval.match(/^(\d+)(m|h|d|w|M)$/);
  if (!match || !INTERVALS.has(interval)) return null;
  const amount = Number(match[1]);
  return amount * (match[2] === 'm' ? 60_000 : match[2] === 'h' ? 3_600_000 : match[2] === 'd' ? 86_400_000 : match[2] === 'w' ? 604_800_000 : 2_592_000_000);
}

export function parseHistoricalFuturesKline(row: unknown, now = Date.now()): HistoricalFuturesCandle | null {
  if (!Array.isArray(row) || row.length < 11) throw new Error('Malformed Binance Futures kline row.');
  const values = row.slice(0, 11).map(numeric);
  if (values.some(value => value === null)) throw new Error('Non-numeric Binance Futures kline field.');
  const [openTime, open, high, low, close, volume, closeTime, quoteVolume, trades, takerBuyBaseVolume, takerBuyQuoteVolume] = values as number[];
  if (!Number.isSafeInteger(openTime) || !Number.isSafeInteger(closeTime) || !Number.isSafeInteger(trades) ||
      openTime < 0 || closeTime <= openTime || trades < 0 ||
      ![open, high, low, close].every(value => value > 0) ||
      ![volume, quoteVolume, takerBuyBaseVolume, takerBuyQuoteVolume].every(value => value >= 0) ||
      high < Math.max(open, close) || low > Math.min(open, close) || high < low ||
      takerBuyBaseVolume > volume + 1e-10 || takerBuyQuoteVolume > quoteVolume + 1e-8) {
    throw new Error('Binance Futures kline violates OHLCV invariants.');
  }
  // An exchange response may include the currently forming candle; never persist it.
  if (closeTime >= now) return null;
  return { openTime, closeTime, open, high, low, close, volume, quoteVolume, trades, takerBuyBaseVolume, takerBuyQuoteVolume };
}

export function validateHistoricalFuturesWindow(input: {
  symbol: string; interval: string; startTime: number; endTime: number; now?: number;
}) {
  const symbol = input.symbol.trim().toUpperCase();
  const interval = input.interval;
  const duration = futuresIntervalMs(interval);
  const now = input.now ?? Date.now();
  if (!/^[A-Z0-9]{2,20}$/.test(symbol)) throw new Error('Invalid Futures symbol.');
  if (!duration) throw new Error('Unsupported Futures interval.');
  if (![input.startTime, input.endTime, now].every(Number.isSafeInteger) ||
      input.startTime < 0 || input.endTime < input.startTime || input.endTime >= now) {
    throw new Error('Historical time range must be valid and end before the current time.');
  }
  if (interval === '1M') {
    const date = new Date(input.startTime);
    if (date.getUTCDate() !== 1 || date.getUTCHours() || date.getUTCMinutes() || date.getUTCSeconds() || date.getUTCMilliseconds()) {
      throw new Error('Monthly history must start at a UTC month boundary.');
    }
  } else if (interval === '1w') {
    // Binance weekly candles open on Monday 00:00 UTC; Unix epoch began on Thursday.
    if ((input.startTime + 3 * 86_400_000) % duration !== 0) {
      throw new Error('Weekly history must start at a Monday UTC candle boundary.');
    }
  } else if (input.startTime % duration !== 0) {
    throw new Error('Historical start time must align to the UTC candle boundary.');
  }
  const estimated = Math.ceil((input.endTime - input.startTime + 1) / duration);
  if (estimated > MAX_CANDLES_PER_INGEST + 2) throw new Error(`Historical request exceeds the ${MAX_CANDLES_PER_INGEST}-candle limit.`);
  return { symbol, interval, duration, now };
}

async function ensureSchema(db: Pool) {
  if (!schemaPromise) schemaPromise = db.query(`
    CREATE TABLE IF NOT EXISTS dro_historical_futures_candles (
      source_id TEXT NOT NULL,
      source_version TEXT NOT NULL,
      market_type TEXT NOT NULL CHECK (market_type = 'FUTURES'),
      symbol TEXT NOT NULL,
      interval TEXT NOT NULL,
      open_time BIGINT NOT NULL,
      close_time BIGINT NOT NULL,
      open_price DOUBLE PRECISION NOT NULL,
      high_price DOUBLE PRECISION NOT NULL,
      low_price DOUBLE PRECISION NOT NULL,
      close_price DOUBLE PRECISION NOT NULL,
      base_volume DOUBLE PRECISION NOT NULL,
      quote_volume DOUBLE PRECISION NOT NULL,
      trade_count INTEGER NOT NULL,
      taker_buy_base_volume DOUBLE PRECISION NOT NULL,
      taker_buy_quote_volume DOUBLE PRECISION NOT NULL,
      ingested_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY (source_id, symbol, interval, open_time)
    );
    CREATE INDEX IF NOT EXISTS dro_historical_futures_lookup_idx
      ON dro_historical_futures_candles (symbol, interval, open_time DESC);
  `).then(() => undefined).catch(error => { schemaPromise = null; throw error; });
  await schemaPromise;
}

export async function fetchHistoricalFuturesCandles(input: {
  symbol: string; interval: string; startTime: number; endTime: number; now?: number;
  fetcher?: typeof fetch; timeoutMs?: number;
}) {
  const validated = validateHistoricalFuturesWindow(input);
  const fetcher = input.fetcher ?? fetch;
  const timeoutMs = input.timeoutMs ?? FETCH_TIMEOUT_MS;
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 500 || timeoutMs > 15_000) {
    throw new Error('Historical fetch timeout must be between 500 and 15000 milliseconds.');
  }
  const collected: HistoricalFuturesCandle[] = [];
  let cursor = input.startTime;
  while (cursor <= input.endTime && collected.length < MAX_CANDLES_PER_INGEST) {
    const url = new URL('https://fapi.binance.com/fapi/v1/klines');
    url.searchParams.set('symbol', validated.symbol);
    url.searchParams.set('interval', validated.interval);
    url.searchParams.set('startTime', String(cursor));
    url.searchParams.set('endTime', String(input.endTime));
    url.searchParams.set('limit', String(PAGE_SIZE));
    const response = await fetcher(url, { cache: 'no-store', signal: AbortSignal.timeout(timeoutMs), headers: { accept: 'application/json' } });
    if (!response.ok) throw new Error(`Binance Futures history returned HTTP ${response.status}.`);
    const rows: unknown = await response.json();
    if (!Array.isArray(rows)) throw new Error('Binance Futures history response is not an array.');
    if (rows.length === 0) break;
    let lastRawCloseTime = cursor - 1;
    for (const raw of rows) {
      if (!Array.isArray(raw) || !Number.isSafeInteger(numeric(raw[0])) || !Number.isSafeInteger(numeric(raw[6]))) {
        throw new Error('Binance Futures history contains an invalid timestamp.');
      }
      const openTime = Number(raw[0]);
      const closeTime = Number(raw[6]);
      if (openTime < cursor || openTime > input.endTime || closeTime <= openTime || closeTime < lastRawCloseTime) {
        throw new Error('Binance Futures history is unordered or outside the requested window.');
      }
      lastRawCloseTime = closeTime;
      const candle = parseHistoricalFuturesKline(raw, validated.now);
      if (candle) {
        const previous = collected[collected.length - 1];
        if (previous && candle.openTime !== previous.closeTime + 1) {
          throw new Error('Binance Futures history contains a gap or overlap; no partial history was stored.');
        }
        collected.push(candle);
        if (collected.length > MAX_CANDLES_PER_INGEST) throw new Error('Historical candle cap exceeded.');
      }
    }
    const next = lastRawCloseTime + 1;
    if (next <= cursor || rows.length < PAGE_SIZE || lastRawCloseTime >= input.endTime) break;
    cursor = next;
  }
  return { ...validated, candles: collected, sourceId: FUTURES_SOURCE_ID, sourceVersion: SOURCE_VERSION };
}

export function validateHistoricalFuturesCandleBatch(input: {
  symbol: string; interval: string; candles: HistoricalFuturesCandle[]; now?: number;
}) {
  const symbol = input.symbol.trim().toUpperCase();
  const duration = futuresIntervalMs(input.interval);
  const now = input.now ?? Date.now();
  if (!/^[A-Z0-9]{2,20}$/.test(symbol) || !duration || !Number.isSafeInteger(now) || now < 0) {
    throw new Error('Invalid Futures candle batch identity or clock.');
  }
  let previousOpenTime = -1;
  let previousCloseTime = -1;
  for (const candle of input.candles) {
    if (![candle.openTime, candle.closeTime, candle.open, candle.high, candle.low, candle.close,
      candle.volume, candle.quoteVolume, candle.trades, candle.takerBuyBaseVolume,
      candle.takerBuyQuoteVolume].every(Number.isFinite) ||
      !Number.isSafeInteger(candle.openTime) || !Number.isSafeInteger(candle.closeTime) ||
      !Number.isSafeInteger(candle.trades) || candle.openTime < 0 || candle.closeTime <= candle.openTime ||
      candle.closeTime >= now || candle.openTime <= previousOpenTime || candle.openTime <= previousCloseTime ||
      ![candle.open, candle.high, candle.low, candle.close].every(value => value > 0) ||
      candle.high < Math.max(candle.open, candle.close) || candle.low > Math.min(candle.open, candle.close) ||
      candle.high < candle.low || candle.volume < 0 || candle.quoteVolume < 0 || candle.trades < 0 ||
      candle.takerBuyBaseVolume < 0 || candle.takerBuyBaseVolume > candle.volume + 1e-10 ||
      candle.takerBuyQuoteVolume < 0 || candle.takerBuyQuoteVolume > candle.quoteVolume + 1e-8) {
      throw new Error('Futures candle batch failed timestamp or OHLCV integrity validation.');
    }
    if (input.interval === '1M') {
      const open = new Date(candle.openTime);
      const next = new Date(Date.UTC(open.getUTCFullYear(), open.getUTCMonth() + 1, 1));
      if (open.getUTCDate() !== 1 || open.getUTCHours() || open.getUTCMinutes() ||
          open.getUTCSeconds() || open.getUTCMilliseconds() || candle.closeTime !== next.getTime() - 1) {
        throw new Error('Monthly Futures candle does not match its UTC calendar boundary.');
      }
    } else {
      const aligned = input.interval === '1w'
        ? (candle.openTime + 3 * 86_400_000) % duration === 0
        : candle.openTime % duration === 0;
      if (!aligned || candle.closeTime !== candle.openTime + duration - 1) {
        throw new Error('Futures candle does not match its UTC interval boundary.');
      }
    }
    previousOpenTime = candle.openTime;
    previousCloseTime = candle.closeTime;
  }
  return { symbol, interval: input.interval, candles: input.candles, now };
}

export async function persistHistoricalFuturesCandles(input: {
  symbol: string; interval: string; candles: HistoricalFuturesCandle[];
}) {
  const validated = validateHistoricalFuturesCandleBatch(input);
  const db = database();
  if (!db) return { configured: false, persisted: 0 };
  if (validated.candles.length === 0) return { configured: true, persisted: 0 };
  await ensureSchema(db);
  const client = await db.connect();
  let persisted = 0;
  try {
    await client.query('BEGIN');
    for (let offset = 0; offset < validated.candles.length; offset += 250) {
      const batch = validated.candles.slice(offset, offset + 250);
      const values: unknown[] = [];
      const rows = batch.map((candle, index) => {
        const base = index * 16;
        values.push(FUTURES_SOURCE_ID, SOURCE_VERSION, 'FUTURES', validated.symbol, validated.interval,
          candle.openTime, candle.closeTime, candle.open, candle.high, candle.low, candle.close,
          candle.volume, candle.quoteVolume, candle.trades, candle.takerBuyBaseVolume, candle.takerBuyQuoteVolume);
        return `(${Array.from({ length: 16 }, (_, field) => `$${base + field + 1}`).join(',')})`;
      });
      const result = await client.query(`
        INSERT INTO dro_historical_futures_candles
        (source_id,source_version,market_type,symbol,interval,open_time,close_time,open_price,high_price,low_price,close_price,base_volume,quote_volume,trade_count,taker_buy_base_volume,taker_buy_quote_volume)
        VALUES ${rows.join(',')}
        ON CONFLICT (source_id,symbol,interval,open_time) DO UPDATE SET
          source_version=EXCLUDED.source_version,close_time=EXCLUDED.close_time,
          open_price=EXCLUDED.open_price,high_price=EXCLUDED.high_price,low_price=EXCLUDED.low_price,
          close_price=EXCLUDED.close_price,base_volume=EXCLUDED.base_volume,quote_volume=EXCLUDED.quote_volume,
          trade_count=EXCLUDED.trade_count,taker_buy_base_volume=EXCLUDED.taker_buy_base_volume,
          taker_buy_quote_volume=EXCLUDED.taker_buy_quote_volume,ingested_at=NOW()
        WHERE (dro_historical_futures_candles.close_time,dro_historical_futures_candles.open_price,
          dro_historical_futures_candles.high_price,dro_historical_futures_candles.low_price,
          dro_historical_futures_candles.close_price,dro_historical_futures_candles.base_volume,
          dro_historical_futures_candles.quote_volume,dro_historical_futures_candles.trade_count,
          dro_historical_futures_candles.taker_buy_base_volume,dro_historical_futures_candles.taker_buy_quote_volume)
        IS DISTINCT FROM (EXCLUDED.close_time,EXCLUDED.open_price,EXCLUDED.high_price,EXCLUDED.low_price,
          EXCLUDED.close_price,EXCLUDED.base_volume,EXCLUDED.quote_volume,EXCLUDED.trade_count,
          EXCLUDED.taker_buy_base_volume,EXCLUDED.taker_buy_quote_volume)
      `, values);
      persisted += result.rowCount ?? 0;
    }
    await client.query('COMMIT');
    return { configured: true, persisted };
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}


export async function loadStoredHistoricalFuturesCandles(input: {
  symbol: string; interval: string; limit: number; now?: number;
}) {
  const symbol = input.symbol.trim().toUpperCase();
  if (!/^[A-Z0-9]{2,20}$/.test(symbol) || !futuresIntervalMs(input.interval)) {
    throw new Error('Invalid stored Futures history query.');
  }
  if (!Number.isSafeInteger(input.limit) || input.limit < 120 || input.limit > MAX_CANDLES_PER_INGEST) {
    throw new Error('Stored history limit must be between 120 and 10000 candles.');
  }
  const db = database();
  if (!db) return { configured: false as const, candles: [] as HistoricalFuturesCandle[] };
  await ensureSchema(db);
  const result = await db.query(
    `SELECT open_time,close_time,open_price,high_price,low_price,close_price,base_volume,quote_volume,trade_count,taker_buy_base_volume,taker_buy_quote_volume
     FROM dro_historical_futures_candles
     WHERE source_id=$1 AND market_type='FUTURES' AND symbol=$2 AND interval=$3
     ORDER BY open_time DESC LIMIT $4`,
    [FUTURES_SOURCE_ID, symbol, input.interval, input.limit],
  );
  const candles = result.rows.reverse().map(row => ({
    openTime: Number(row.open_time), closeTime: Number(row.close_time),
    open: Number(row.open_price), high: Number(row.high_price), low: Number(row.low_price),
    close: Number(row.close_price), volume: Number(row.base_volume),
    quoteVolume: Number(row.quote_volume), trades: Number(row.trade_count),
    takerBuyBaseVolume: Number(row.taker_buy_base_volume),
    takerBuyQuoteVolume: Number(row.taker_buy_quote_volume),
  }));
  const now = input.now ?? Date.now();
  for (const candle of candles) {
    if (![candle.openTime,candle.closeTime,candle.open,candle.high,candle.low,candle.close,candle.volume,
      candle.quoteVolume,candle.trades,candle.takerBuyBaseVolume,candle.takerBuyQuoteVolume].every(Number.isFinite) ||
      !Number.isSafeInteger(candle.openTime) || !Number.isSafeInteger(candle.closeTime) ||
      candle.closeTime >= now || candle.open <= 0 || candle.high < Math.max(candle.open,candle.close) ||
      candle.low > Math.min(candle.open,candle.close) || candle.high < candle.low ||
      candle.close <= 0 || candle.volume < 0 || candle.quoteVolume < 0 || candle.trades < 0 ||
      candle.takerBuyBaseVolume < 0 || candle.takerBuyBaseVolume > candle.volume + 1e-10 ||
      candle.takerBuyQuoteVolume < 0 || candle.takerBuyQuoteVolume > candle.quoteVolume + 1e-8) {
      throw new Error('Stored Futures history failed integrity validation.');
    }
  }
  return { configured: true as const, candles };
}
