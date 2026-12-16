import { Pool } from 'pg';

export const FUNDING_SOURCE_ID = 'binance-usdm-futures-funding';
const SOURCE_VERSION = 'binance-fapi-funding-rate-v1';
const MAX_EVENTS_PER_INGEST = 20_000;
const PAGE_SIZE = 1_000;
const FETCH_TIMEOUT_MS = 8_000;
const MAX_ABS_FUNDING_RATE = 0.05;

export type HistoricalFundingEvent = {
  symbol: string;
  fundingTime: number;
  fundingRate: number;
  markPrice: number;
};

export type FundingCoverage = { startTime: number; endTime: number };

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

function finiteNumber(value: unknown): number | null {
  if (value === null || value === undefined || (typeof value === 'string' && value.trim() === '')) return null;
  const n = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(n) ? n : null;
}

export function parseHistoricalFundingEvent(raw: unknown, symbol: string, now = Date.now()): HistoricalFundingEvent {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('Malformed Binance funding-rate event.');
  const row = raw as Record<string, unknown>;
  const eventSymbol = typeof row.symbol === 'string' ? row.symbol.toUpperCase() : symbol;
  const fundingTime = finiteNumber(row.fundingTime);
  const fundingRate = finiteNumber(row.fundingRate);
  const markPrice = finiteNumber(row.markPrice);
  if (eventSymbol !== symbol || fundingTime === null || fundingRate === null || markPrice === null ||
      !Number.isSafeInteger(fundingTime) || fundingTime < 0 || fundingTime > now ||
      Math.abs(fundingRate) > MAX_ABS_FUNDING_RATE || markPrice <= 0) {
    throw new Error('Binance funding-rate event failed symbol, timestamp, rate or mark-price validation.');
  }
  return { symbol, fundingTime, fundingRate, markPrice };
}

export function validateFundingWindow(input: {
  symbol: string; startTime: number; endTime: number; now?: number;
}) {
  const symbol = input.symbol.trim().toUpperCase();
  const now = input.now ?? Date.now();
  if (!/^[A-Z0-9]{2,20}$/.test(symbol) ||
      ![input.startTime, input.endTime, now].every(Number.isSafeInteger) ||
      input.startTime < 0 || input.endTime < input.startTime || input.endTime >= now) {
    throw new Error('Invalid historical Futures funding window.');
  }
  return { symbol, startTime: input.startTime, endTime: input.endTime, now };
}

async function ensureSchema(db: Pool) {
  if (!schemaPromise) schemaPromise = db.query(`
    CREATE TABLE IF NOT EXISTS dro_historical_futures_funding (
      source_id TEXT NOT NULL,
      source_version TEXT NOT NULL,
      symbol TEXT NOT NULL,
      funding_time BIGINT NOT NULL,
      funding_rate DOUBLE PRECISION NOT NULL,
      mark_price DOUBLE PRECISION NOT NULL,
      ingested_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY (source_id, symbol, funding_time)
    );
    CREATE INDEX IF NOT EXISTS dro_historical_futures_funding_lookup_idx
      ON dro_historical_futures_funding (symbol, funding_time);
    CREATE TABLE IF NOT EXISTS dro_historical_futures_funding_coverage (
      source_id TEXT NOT NULL,
      symbol TEXT NOT NULL,
      start_time BIGINT NOT NULL,
      end_time BIGINT NOT NULL,
      source_version TEXT NOT NULL,
      ingested_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY (source_id, symbol, start_time, end_time),
      CHECK (end_time >= start_time)
    );
    CREATE INDEX IF NOT EXISTS dro_historical_futures_funding_coverage_idx
      ON dro_historical_futures_funding_coverage (symbol, start_time, end_time);
  `).then(() => undefined).catch(error => { schemaPromise = null; throw error; });
  await schemaPromise;
}

export async function fetchHistoricalFuturesFunding(input: {
  symbol: string; startTime: number; endTime: number; now?: number; fetcher?: typeof fetch;
}) {
  const validated = validateFundingWindow(input);
  const fetcher = input.fetcher ?? fetch;
  const events: HistoricalFundingEvent[] = [];
  let cursor = validated.startTime;
  let queryComplete = false;
  while (cursor <= validated.endTime && events.length < MAX_EVENTS_PER_INGEST) {
    const url = new URL('https://fapi.binance.com/fapi/v1/fundingRate');
    url.searchParams.set('symbol', validated.symbol);
    url.searchParams.set('startTime', String(cursor));
    url.searchParams.set('endTime', String(validated.endTime));
    url.searchParams.set('limit', String(PAGE_SIZE));
    const response = await fetcher(url, {
      cache: 'no-store',
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      headers: { accept: 'application/json' },
    });
    if (!response.ok) throw new Error('Binance Futures funding history returned HTTP ' + response.status + '.');
    const rows: unknown = await response.json();
    if (!Array.isArray(rows)) throw new Error('Binance Futures funding response is not an array.');
    if (rows.length === 0) { queryComplete = true; break; }
    let lastTime = cursor - 1;
    for (const raw of rows) {
      const event = parseHistoricalFundingEvent(raw, validated.symbol, validated.now);
      if (event.fundingTime < cursor || event.fundingTime > validated.endTime || event.fundingTime <= lastTime) {
        throw new Error('Funding history is unordered, duplicated or outside the requested window.');
      }
      lastTime = event.fundingTime;
      events.push(event);
      if (events.length > MAX_EVENTS_PER_INGEST) throw new Error('Funding event cap exceeded.');
    }
    if (rows.length < PAGE_SIZE || lastTime >= validated.endTime) { queryComplete = true; break; }
    cursor = lastTime + 1;
  }
  if (!queryComplete) throw new Error('Funding history exceeded the ingestion cap before the requested window was fully paginated.');
  return { ...validated, events, sourceId: FUNDING_SOURCE_ID, sourceVersion: SOURCE_VERSION };
}

export async function persistHistoricalFuturesFunding(input: {
  symbol: string; startTime: number; endTime: number; events: HistoricalFundingEvent[];
}) {
  const window = validateFundingWindow({ ...input, now: Date.now() });
  const symbol = window.symbol;
  if (!Array.isArray(input.events) || input.events.length > MAX_EVENTS_PER_INGEST ||
      input.events.some((event, index) => !event || event.symbol !== symbol || !Number.isSafeInteger(event.fundingTime) ||
      event.fundingTime < window.startTime || event.fundingTime > window.endTime || event.fundingTime >= window.now ||
      (index > 0 && event.fundingTime <= input.events[index - 1].fundingTime) ||
      !Number.isFinite(event.fundingRate) || Math.abs(event.fundingRate) > MAX_ABS_FUNDING_RATE ||
      !Number.isFinite(event.markPrice) || event.markPrice <= 0)) {
    throw new Error('Funding archive batch failed persistence validation.');
  }
  const db = database();
  if (!db) return { configured: false, persisted: 0 };
  await ensureSchema(db);
  const client = await db.connect();
  let persisted = 0;
  try {
    await client.query('BEGIN');
    for (let offset = 0; offset < input.events.length; offset += 250) {
      const batch = input.events.slice(offset, offset + 250);
      const values: unknown[] = [];
      const rows = batch.map((event, index) => {
        const base = index * 6;
        values.push(FUNDING_SOURCE_ID, SOURCE_VERSION, event.symbol, event.fundingTime, event.fundingRate, event.markPrice);
        return '(' + Array.from({ length: 6 }, (_, field) => '$' + (base + field + 1)).join(',') + ')';
      });
      const result = await client.query(
        'INSERT INTO dro_historical_futures_funding (source_id,source_version,symbol,funding_time,funding_rate,mark_price) VALUES ' +
        rows.join(',') +
        ' ON CONFLICT (source_id,symbol,funding_time) DO UPDATE SET source_version=EXCLUDED.source_version,' +
        ' funding_rate=EXCLUDED.funding_rate,mark_price=EXCLUDED.mark_price,ingested_at=NOW()' +
        ' WHERE (dro_historical_futures_funding.funding_rate,dro_historical_futures_funding.mark_price)' +
        ' IS DISTINCT FROM (EXCLUDED.funding_rate,EXCLUDED.mark_price)',
        values,
      );
      persisted += result.rowCount ?? 0;
    }
    await client.query(
      'INSERT INTO dro_historical_futures_funding_coverage (source_id,symbol,start_time,end_time,source_version)' +
      ' VALUES ($1,$2,$3,$4,$5) ON CONFLICT (source_id,symbol,start_time,end_time)' +
      ' DO UPDATE SET source_version=EXCLUDED.source_version,ingested_at=NOW()',
      [FUNDING_SOURCE_ID, symbol, window.startTime, window.endTime, SOURCE_VERSION],
    );
    await client.query('COMMIT');
    return { configured: true, persisted };
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

export async function loadStoredHistoricalFuturesFunding(input: {
  symbol: string; startTime: number; endTime: number;
}) {
  const validated = validateFundingWindow({ ...input, now: Date.now() });
  const db = database();
  if (!db) return { configured: false as const, events: [] as HistoricalFundingEvent[], coverage: [] as FundingCoverage[] };
  await ensureSchema(db);
  const [eventResult, coverageResult] = await Promise.all([
    db.query(
      'SELECT symbol,funding_time,funding_rate,mark_price FROM dro_historical_futures_funding' +
      ' WHERE source_id=$1 AND source_version=$2 AND symbol=$3 AND funding_time > $4 AND funding_time <= $5 ORDER BY funding_time ASC',
      [FUNDING_SOURCE_ID, SOURCE_VERSION, validated.symbol, validated.startTime, validated.endTime],
    ),
    db.query(
      'SELECT start_time,end_time FROM dro_historical_futures_funding_coverage' +
      ' WHERE source_id=$1 AND source_version=$2 AND symbol=$3 AND start_time <= $5 AND end_time >= $4 ORDER BY start_time ASC',
      [FUNDING_SOURCE_ID, SOURCE_VERSION, validated.symbol, validated.startTime, validated.endTime],
    ),
  ]);
  const events = eventResult.rows.map(row => {
    const event = {
      symbol: String(row.symbol),
      fundingTime: Number(row.funding_time),
      fundingRate: Number(row.funding_rate),
      markPrice: Number(row.mark_price),
    };
    if (event.symbol !== validated.symbol || !Number.isSafeInteger(event.fundingTime) ||
        event.fundingTime <= validated.startTime || event.fundingTime > validated.endTime ||
        event.fundingTime >= validated.now || !Number.isFinite(event.fundingRate) ||
        Math.abs(event.fundingRate) > MAX_ABS_FUNDING_RATE || !Number.isFinite(event.markPrice) || event.markPrice <= 0) {
      throw new Error('Stored historical funding event failed integrity validation.');
    }
    return event;
  });
  const coverage = coverageResult.rows.map(row => ({
    startTime: Number(row.start_time), endTime: Number(row.end_time),
  }));
  if (coverage.some(receipt => !Number.isSafeInteger(receipt.startTime) ||
      !Number.isSafeInteger(receipt.endTime) || receipt.startTime < 0 ||
      receipt.endTime < receipt.startTime || receipt.startTime > validated.endTime ||
      receipt.endTime < validated.startTime || receipt.endTime >= validated.now)) {
    throw new Error('Stored historical funding coverage receipt failed integrity validation.');
  }
  return { configured: true as const, events, coverage };
}

export function hasCompleteFundingCoverage(
  coverage: FundingCoverage[],
  startTime: number,
  endTime: number,
): boolean {
  if (endTime <= startTime) return true;
  const intervals = coverage
    .filter(x => Number.isSafeInteger(x.startTime) && Number.isSafeInteger(x.endTime) && x.endTime >= x.startTime)
    .map(x => ({ startTime: x.startTime, endTime: x.endTime }))
    .sort((a, b) => a.startTime - b.startTime);
  let coveredUntil = startTime;
  for (const interval of intervals) {
    if (interval.endTime <= coveredUntil) continue;
    if (interval.startTime > coveredUntil) return false;
    coveredUntil = Math.max(coveredUntil, interval.endTime);
    if (coveredUntil >= endTime) return true;
  }
  return false;
}

/** Funding return is expressed as a percentage of entry notional for a unit-notional position.
 * Positive rates mean longs pay and shorts receive; negative rates reverse the cash flow.
 * Events are charged on (entryTime, exitTime], using the event's recorded mark price.
 */
export function calculateTradeFundingReturnPct(input: {
  side: 'LONG' | 'SHORT'; entryPrice: number; entryTime: number; exitTime: number;
  events: HistoricalFundingEvent[];
}): number {
  if (!Number.isFinite(input.entryPrice) || input.entryPrice <= 0 ||
      !Number.isSafeInteger(input.entryTime) || !Number.isSafeInteger(input.exitTime) ||
      input.exitTime < input.entryTime) throw new Error('Invalid trade interval for funding calculation.');
  let total = 0;
  for (const event of input.events) {
    if (event.fundingTime <= input.entryTime || event.fundingTime > input.exitTime) continue;
    if (!Number.isFinite(event.fundingRate) || Math.abs(event.fundingRate) > MAX_ABS_FUNDING_RATE ||
        !Number.isFinite(event.markPrice) || event.markPrice <= 0) throw new Error('Invalid funding event in trade calculation.');
    const sideSign = input.side === 'LONG' ? 1 : -1;
    total += -sideSign * event.fundingRate * event.markPrice / input.entryPrice * 100;
  }
  return Number(total.toFixed(8));
}
