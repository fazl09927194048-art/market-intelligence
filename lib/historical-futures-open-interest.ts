import { Pool } from 'pg';

export const OPEN_INTEREST_SOURCE_ID = 'binance-usdm-open-interest-statistics';
const SOURCE_VERSION = 'binance-futures-open-interest-hist-v1';
const PAGE_SIZE = 500;
const MAX_POINTS_PER_INGEST = 5_000;
const FETCH_TIMEOUT_MS = 8_000;
const PERIOD_MS: Record<string, number> = {
  '5m': 300_000, '15m': 900_000, '30m': 1_800_000,
  '1h': 3_600_000, '2h': 7_200_000, '4h': 14_400_000,
  '6h': 21_600_000, '12h': 43_200_000, '1d': 86_400_000,
};

export type HistoricalOpenInterestPoint = {
  symbol: string;
  period: string;
  timestamp: number;
  sumOpenInterest: number;
  sumOpenInterestValue: number;
};
export type OpenInterestCoverage = { startTime: number; endTime: number; period: string };

let pool: Pool | null = null;
let schemaPromise: Promise<void> | null = null;

function database(): Pool | null {
  if (!process.env.DATABASE_URL) return null;
  if (!pool) pool = new Pool({
    connectionString: process.env.DATABASE_URL, max: 3,
    idleTimeoutMillis: 30_000, connectionTimeoutMillis: 5_000,
    ssl: process.env.DATABASE_SSL === 'false' ? false : { rejectUnauthorized: false },
  });
  return pool;
}
function numberValue(value: unknown): number | null {
  if (value === null || value === undefined || (typeof value === 'string' && !value.trim())) return null;
  const valueNumber = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(valueNumber) ? valueNumber : null;
}
export function validateOpenInterestWindow(input: {
  symbol: string; period: string; startTime: number; endTime: number; now?: number;
}) {
  const symbol = input.symbol.trim().toUpperCase();
  const periodMs = PERIOD_MS[input.period];
  const now = input.now ?? Date.now();
  if (!/^[A-Z0-9]{2,20}$/.test(symbol) || !periodMs ||
      ![input.startTime, input.endTime, now].every(Number.isSafeInteger) ||
      input.startTime < 0 || input.endTime <= input.startTime || input.endTime >= now ||
      input.endTime - input.startTime > 30 * 86_400_000) {
    throw new Error('Invalid open-interest window. Binance history is limited to the latest month.');
  }
  return { symbol, period: input.period, periodMs, startTime: input.startTime, endTime: input.endTime, now };
}
export function parseHistoricalOpenInterestPoint(
  raw: unknown, symbol: string, period: string, startTime: number, endTime: number, now = Date.now(),
): HistoricalOpenInterestPoint {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('Malformed open-interest point.');
  const row = raw as Record<string, unknown>;
  const pointSymbol = typeof row.symbol === 'string' ? row.symbol.toUpperCase() : symbol;
  const timestamp = numberValue(row.timestamp);
  const sumOpenInterest = numberValue(row.sumOpenInterest);
  const sumOpenInterestValue = numberValue(row.sumOpenInterestValue);
  if (pointSymbol !== symbol || timestamp === null || sumOpenInterest === null || sumOpenInterestValue === null ||
      !Number.isSafeInteger(timestamp) || timestamp < startTime || timestamp > endTime || timestamp >= now ||
      sumOpenInterest <= 0 || sumOpenInterestValue <= 0) {
    throw new Error('Open-interest point failed symbol, time or numeric integrity validation.');
  }
  return { symbol, period, timestamp, sumOpenInterest, sumOpenInterestValue };
}
async function ensureSchema(db: Pool) {
  if (!schemaPromise) schemaPromise = db.query(`
    CREATE TABLE IF NOT EXISTS dro_historical_futures_open_interest (
      source_id TEXT NOT NULL, source_version TEXT NOT NULL, symbol TEXT NOT NULL,
      period TEXT NOT NULL, timestamp BIGINT NOT NULL,
      sum_open_interest DOUBLE PRECISION NOT NULL,
      sum_open_interest_value DOUBLE PRECISION NOT NULL,
      ingested_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY (source_id, symbol, period, timestamp)
    );
    CREATE INDEX IF NOT EXISTS dro_historical_futures_oi_lookup_idx
      ON dro_historical_futures_open_interest (symbol, period, timestamp);
    CREATE TABLE IF NOT EXISTS dro_historical_futures_open_interest_coverage (
      source_id TEXT NOT NULL, source_version TEXT NOT NULL, symbol TEXT NOT NULL,
      period TEXT NOT NULL, start_time BIGINT NOT NULL, end_time BIGINT NOT NULL,
      ingested_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY (source_id, symbol, period, start_time, end_time),
      CHECK (end_time > start_time)
    );
  `).then(() => undefined).catch(error => { schemaPromise = null; throw error; });
  await schemaPromise;
}
export async function fetchHistoricalFuturesOpenInterest(input: {
  symbol: string; period: string; startTime: number; endTime: number;
  now?: number; fetcher?: typeof fetch;
}) {
  const window = validateOpenInterestWindow(input);
  const fetcher = input.fetcher ?? fetch;
  const points: HistoricalOpenInterestPoint[] = [];
  let cursor = window.startTime;
  let complete = false;
  while (cursor <= window.endTime && points.length < MAX_POINTS_PER_INGEST) {
    const url = new URL('https://fapi.binance.com/futures/data/openInterestHist');
    url.searchParams.set('symbol', window.symbol);
    url.searchParams.set('period', window.period);
    url.searchParams.set('startTime', String(cursor));
    url.searchParams.set('endTime', String(window.endTime));
    url.searchParams.set('limit', String(PAGE_SIZE));
    const response = await fetcher(url, {
      cache: 'no-store', signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      headers: { accept: 'application/json' },
    });
    if (!response.ok) throw new Error('Binance open-interest history returned HTTP ' + response.status + '.');
    const rows: unknown = await response.json();
    if (!Array.isArray(rows)) throw new Error('Binance open-interest response is not an array.');
    if (rows.length === 0) { complete = true; break; }
    let lastTimestamp = cursor - 1;
    for (const raw of rows) {
      const point = parseHistoricalOpenInterestPoint(raw, window.symbol, window.period, cursor, window.endTime, window.now);
      if (point.timestamp <= lastTimestamp) throw new Error('Open-interest history is unordered or duplicated.');
      lastTimestamp = point.timestamp;
      points.push(point);
      if (points.length > MAX_POINTS_PER_INGEST) throw new Error('Open-interest point cap exceeded.');
    }
    if (rows.length < PAGE_SIZE || lastTimestamp >= window.endTime) { complete = true; break; }
    cursor = lastTimestamp + 1;
  }
  if (!complete) throw new Error('Open-interest history exceeded the ingestion cap before pagination completed.');
  return { ...window, points, sourceId: OPEN_INTEREST_SOURCE_ID, sourceVersion: SOURCE_VERSION,
    caveat: 'Binance omits periods with no trades; a completed request window does not imply one point per period.' };
}
export async function persistHistoricalFuturesOpenInterest(input: {
  symbol: string; period: string; startTime: number; endTime: number;
  points: HistoricalOpenInterestPoint[];
}) {
  const window = validateOpenInterestWindow({ ...input, now: Date.now() });
  if (!Array.isArray(input.points) || input.points.length > MAX_POINTS_PER_INGEST ||
      input.points.some((point, index) => !point || point.symbol !== window.symbol || point.period !== window.period ||
      !Number.isSafeInteger(point.timestamp) || point.timestamp < window.startTime || point.timestamp > window.endTime ||
      point.timestamp >= window.now || (index > 0 && point.timestamp <= input.points[index - 1].timestamp) ||
      !Number.isFinite(point.sumOpenInterest) || point.sumOpenInterest <= 0 ||
      !Number.isFinite(point.sumOpenInterestValue) || point.sumOpenInterestValue <= 0)) {
    throw new Error('Open-interest archive batch failed persistence validation.');
  }
  const db = database();
  if (!db) return { configured: false, persisted: 0 };
  await ensureSchema(db);
  const client = await db.connect();
  let persisted = 0;
  try {
    await client.query('BEGIN');
    for (let offset = 0; offset < input.points.length; offset += 200) {
      const batch = input.points.slice(offset, offset + 200);
      const values: unknown[] = [];
      const rows = batch.map((point, index) => {
        const base = index * 7;
        values.push(OPEN_INTEREST_SOURCE_ID, SOURCE_VERSION, point.symbol, point.period,
          point.timestamp, point.sumOpenInterest, point.sumOpenInterestValue);
        return '(' + Array.from({ length: 7 }, (_, field) => '$' + (base + field + 1)).join(',') + ')';
      });
      const result = await client.query(
        'INSERT INTO dro_historical_futures_open_interest ' +
        '(source_id,source_version,symbol,period,timestamp,sum_open_interest,sum_open_interest_value) VALUES ' +
        rows.join(',') +
        ' ON CONFLICT (source_id,symbol,period,timestamp) DO UPDATE SET source_version=EXCLUDED.source_version,' +
        ' sum_open_interest=EXCLUDED.sum_open_interest,sum_open_interest_value=EXCLUDED.sum_open_interest_value,' +
        ' ingested_at=NOW() WHERE (dro_historical_futures_open_interest.sum_open_interest,' +
        ' dro_historical_futures_open_interest.sum_open_interest_value) IS DISTINCT FROM ' +
        '(EXCLUDED.sum_open_interest,EXCLUDED.sum_open_interest_value)', values,
      );
      persisted += result.rowCount ?? 0;
    }
    await client.query(
      'INSERT INTO dro_historical_futures_open_interest_coverage ' +
      '(source_id,source_version,symbol,period,start_time,end_time) VALUES ($1,$2,$3,$4,$5,$6) ' +
      'ON CONFLICT (source_id,symbol,period,start_time,end_time) DO UPDATE SET source_version=EXCLUDED.source_version,ingested_at=NOW()',
      [OPEN_INTEREST_SOURCE_ID, SOURCE_VERSION, window.symbol, window.period, window.startTime, window.endTime],
    );
    await client.query('COMMIT');
    return { configured: true, persisted };
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally { client.release(); }
}
export async function loadStoredHistoricalFuturesOpenInterest(input: {
  symbol: string; period: string; startTime: number; endTime: number;
}) {
  const window = validateOpenInterestWindow({ ...input, now: Date.now() });
  const db = database();
  if (!db) return { configured: false as const, points: [] as HistoricalOpenInterestPoint[], coverage: [] as OpenInterestCoverage[] };
  await ensureSchema(db);
  const [pointResult, coverageResult] = await Promise.all([
    db.query(
      'SELECT symbol,period,timestamp,sum_open_interest,sum_open_interest_value FROM dro_historical_futures_open_interest ' +
      'WHERE source_id=$1 AND source_version=$2 AND symbol=$3 AND period=$4 AND timestamp >= $5 AND timestamp <= $6 ORDER BY timestamp ASC',
      [OPEN_INTEREST_SOURCE_ID, SOURCE_VERSION, window.symbol, window.period, window.startTime, window.endTime],
    ),
    db.query(
      'SELECT start_time,end_time,period FROM dro_historical_futures_open_interest_coverage ' +
      'WHERE source_id=$1 AND source_version=$2 AND symbol=$3 AND period=$4 AND start_time <= $6 AND end_time >= $5 ORDER BY start_time ASC',
      [OPEN_INTEREST_SOURCE_ID, SOURCE_VERSION, window.symbol, window.period, window.endTime, window.startTime],
    ),
  ]);
  const points = pointResult.rows.map(row => {
    const point = { symbol: String(row.symbol), period: String(row.period), timestamp: Number(row.timestamp),
      sumOpenInterest: Number(row.sum_open_interest), sumOpenInterestValue: Number(row.sum_open_interest_value) };
    if (point.symbol !== window.symbol || point.period !== window.period ||
        !Number.isSafeInteger(point.timestamp) || point.timestamp < window.startTime ||
        point.timestamp > window.endTime || point.timestamp >= window.now ||
        !Number.isFinite(point.sumOpenInterest) || point.sumOpenInterest <= 0 ||
        !Number.isFinite(point.sumOpenInterestValue) || point.sumOpenInterestValue <= 0) {
      throw new Error('Stored open-interest point failed integrity validation.');
    }
    return point;
  });
  const coverage = coverageResult.rows.map(row => ({ startTime: Number(row.start_time),
    endTime: Number(row.end_time), period: String(row.period) }));
  if (coverage.some(receipt => receipt.period !== window.period ||
      !Number.isSafeInteger(receipt.startTime) || !Number.isSafeInteger(receipt.endTime) ||
      receipt.startTime < 0 || receipt.endTime <= receipt.startTime ||
      receipt.startTime > window.endTime || receipt.endTime < window.startTime ||
      receipt.endTime >= window.now)) {
    throw new Error('Stored open-interest coverage receipt failed integrity validation.');
  }
  return { configured: true as const, points, coverage };
}


/** Verifies that stored ingestion receipts cover the requested OI time window.
 * This is archive-ingestion coverage, not proof that Binance emits a point every period.
 */
export function hasCompleteOpenInterestCoverage(
  coverage: OpenInterestCoverage[],
  startTime: number,
  endTime: number,
  period = '5m',
): boolean {
  if (!Number.isSafeInteger(startTime) || !Number.isSafeInteger(endTime) ||
      startTime < 0 || endTime <= startTime) return false;
  const intervals = coverage
    .filter(x => x.period === period && Number.isSafeInteger(x.startTime) &&
      Number.isSafeInteger(x.endTime) && x.endTime > x.startTime)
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
