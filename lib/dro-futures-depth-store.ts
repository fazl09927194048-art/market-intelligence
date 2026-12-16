import { Pool } from 'pg';

export type StoredDepthBook = {
  symbol: string;
  status: 'synchronized' | 'recovery_required';
  lastUpdateId: number | null;
  lastReceivedAtMs: number | null;
  bids: Array<{ price: number; quantity: number }>;
  asks: Array<{ price: number; quantity: number }>;
};

export type FuturesDepthHeartbeat = {
  collectorId: string;
  at: number;
  connected: boolean;
  books: StoredDepthBook[];
};

const MAX_SYMBOLS = 20;
const MAX_LEVELS = 100;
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

function allowedSymbols(): Set<string> {
  const values = (process.env.DRO_FUTURES_DEPTH_SYMBOLS || 'BTCUSDT,ETHUSDT')
    .split(',').map(value => value.trim().toUpperCase()).filter(Boolean);
  if (!values.length || values.length > MAX_SYMBOLS || values.some(value => !/^[A-Z0-9]{2,20}$/.test(value))) {
    throw new Error('DRO_FUTURES_DEPTH_SYMBOLS must contain 1–20 valid symbols.');
  }
  return new Set(values);
}

function parseLevels(value: unknown): Array<{ price: number; quantity: number }> {
  if (!Array.isArray(value) || value.length > MAX_LEVELS) throw new Error('Depth levels must be an array of at most 100 levels.');
  return value.map(item => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) throw new Error('Malformed depth level.');
    const row = item as Record<string, unknown>;
    if (typeof row.price !== 'number' || !Number.isFinite(row.price) || row.price <= 0 ||
        typeof row.quantity !== 'number' || !Number.isFinite(row.quantity) || row.quantity <= 0) {
      throw new Error('Depth level price and quantity must be positive finite numbers.');
    }
    return { price: row.price, quantity: row.quantity };
  });
}

export function parseFuturesDepthHeartbeat(raw: unknown, now = Date.now()): FuturesDepthHeartbeat {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('Malformed Futures depth heartbeat.');
  const value = raw as Record<string, unknown>;
  const collectorId = typeof value.collectorId === 'string' ? value.collectorId.trim() : '';
  if (!/^[a-zA-Z0-9._-]{1,80}$/.test(collectorId) ||
      !Number.isSafeInteger(value.at) || (value.at as number) > now + 5_000 ||
      now - (value.at as number) > 30_000 ||
      typeof value.connected !== 'boolean' ||
      !Array.isArray(value.books) || value.books.length < 1 || value.books.length > MAX_SYMBOLS) {
    throw new Error('Futures depth heartbeat failed identity, timestamp or shape validation.');
  }
  const allow = allowedSymbols();
  const seen = new Set<string>();
  const books = value.books.map(item => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) throw new Error('Malformed Futures depth book.');
    const row = item as Record<string, unknown>;
    const symbol = typeof row.symbol === 'string' ? row.symbol.toUpperCase() : '';
    if (!allow.has(symbol) || seen.has(symbol)) throw new Error('Futures depth symbol is not allowed or is duplicated.');
    seen.add(symbol);
    if (row.status !== 'synchronized' && row.status !== 'recovery_required') throw new Error('Unsupported Futures depth status.');
    if (row.status === 'recovery_required') {
      if (row.lastUpdateId !== null || row.lastReceivedAtMs !== null ||
          !Array.isArray(row.bids) || row.bids.length !== 0 ||
          !Array.isArray(row.asks) || row.asks.length !== 0) {
        throw new Error('Unusable depth books must not retain sequence IDs or levels.');
      }
      return { symbol, status: 'recovery_required' as const, lastUpdateId: null, lastReceivedAtMs: null, bids: [], asks: [] };
    }
    if (!Number.isSafeInteger(row.lastUpdateId) || (row.lastUpdateId as number) < 0 ||
        !Number.isSafeInteger(row.lastReceivedAtMs) || (row.lastReceivedAtMs as number) <= 0 ||
        (row.lastReceivedAtMs as number) > (value.at as number) + 5_000 ||
        now - (row.lastReceivedAtMs as number) > 10_000) {
      throw new Error('Synchronized depth book has an invalid or stale receipt timestamp/sequence.');
    }
    const bids = parseLevels(row.bids);
    const asks = parseLevels(row.asks);
    if (!bids.length || !asks.length ||
        bids.some((level, index) => index > 0 && bids[index - 1].price < level.price) ||
        asks.some((level, index) => index > 0 && asks[index - 1].price > level.price) ||
        bids[0].price >= asks[0].price) {
      throw new Error('Synchronized depth book is empty, unordered, crossed or locked.');
    }
    return {
      symbol, status: 'synchronized' as const, lastUpdateId: row.lastUpdateId as number,
      lastReceivedAtMs: row.lastReceivedAtMs as number, bids, asks,
    };
  });
  return { collectorId, at: value.at as number, connected: value.connected, books };
}

async function ensureSchema(db: Pool) {
  if (!schemaPromise) schemaPromise = db.query(`
    CREATE TABLE IF NOT EXISTS dro_futures_depth_books (
      symbol TEXT PRIMARY KEY,
      collector_id TEXT NOT NULL,
      heartbeat_at BIGINT NOT NULL,
      connected BOOLEAN NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('synchronized','recovery_required')),
      last_update_id BIGINT NULL,
      last_received_at_ms BIGINT NULL,
      bids JSONB NOT NULL,
      asks JSONB NOT NULL,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS dro_futures_depth_books_updated_idx
      ON dro_futures_depth_books (updated_at DESC);
  `).then(() => undefined).catch(error => { schemaPromise = null; throw error; });
  await schemaPromise;
}

export function validatePersistedFuturesDepthLevels(
  bidsRaw: unknown,
  asksRaw: unknown,
): { valid: boolean; bids: Array<{price:number;quantity:number}>; asks: Array<{price:number;quantity:number}> } {
  const decode = (value: unknown) => {
    const parsed = typeof value === 'string' ? JSON.parse(value) : value;
    return parseLevels(parsed);
  };
  try {
    const bids = decode(bidsRaw);
    const asks = decode(asksRaw);
    const orderedBids = bids.every((level,index)=>index===0 || bids[index-1].price>=level.price);
    const orderedAsks = asks.every((level,index)=>index===0 || asks[index-1].price<=level.price);
    const valid = bids.length>0 && asks.length>0 && orderedBids && orderedAsks && bids[0].price<asks[0].price;
    return { valid, bids: valid ? bids : [], asks: valid ? asks : [] };
  } catch {
    return { valid:false, bids:[], asks:[] };
  }
}

export async function persistFuturesDepthHeartbeat(raw: unknown, now = Date.now()) {
  const heartbeat = parseFuturesDepthHeartbeat(raw, now);
  const db = database();
  if (!db) return { configured: false as const, booksPersisted: 0 };
  await ensureSchema(db);
  const client = await db.connect();
  try {
    await client.query('BEGIN');
    let booksPersisted = 0;
    for (const book of heartbeat.books) {
      const saved = await client.query(
        'INSERT INTO dro_futures_depth_books ' +
        '(symbol,collector_id,heartbeat_at,connected,status,last_update_id,last_received_at_ms,bids,asks) ' +
        'VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9::jsonb) ' +
        'ON CONFLICT (symbol) DO UPDATE SET collector_id=EXCLUDED.collector_id,heartbeat_at=EXCLUDED.heartbeat_at,' +
        'connected=EXCLUDED.connected,status=EXCLUDED.status,last_update_id=EXCLUDED.last_update_id,' +
        'last_received_at_ms=EXCLUDED.last_received_at_ms,bids=EXCLUDED.bids,asks=EXCLUDED.asks,updated_at=NOW() ' +
        'WHERE EXCLUDED.heartbeat_at >= dro_futures_depth_books.heartbeat_at',
        [book.symbol, heartbeat.collectorId, heartbeat.at, heartbeat.connected, book.status,
          book.lastUpdateId, book.lastReceivedAtMs, JSON.stringify(book.bids), JSON.stringify(book.asks)],
      );
      booksPersisted += saved.rowCount ?? 0;
    }
    if (booksPersisted !== heartbeat.books.length) throw new Error('Futures depth heartbeat is older than persisted data; stale write rejected.');
    await client.query('COMMIT');
    return { configured: true as const, booksPersisted };
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally { client.release(); }
}


export async function loadStoredFuturesDepthBook(input: { symbol: string; now?: number }) {
  const symbol = input.symbol.trim().toUpperCase();
  const now = input.now ?? Date.now();
  if (!/^[A-Z0-9]{2,20}$/.test(symbol) || !Number.isSafeInteger(now) || now < 0 ||
      !allowedSymbols().has(symbol)) throw new Error('Invalid or disallowed Futures depth lookup.');
  const db = database();
  if (!db) return {
    configured: false, symbol, healthy: false, connected: false, status: 'unavailable' as const,
    heartbeatAt: null, heartbeatAgeMs: null, lastUpdateId: null, lastReceivedAtMs: null,
    eventAgeMs: null, bids: [], asks: [], warnings: ['DATABASE_URL is not configured.'],
  };
  await ensureSchema(db);
  const result = await db.query(
    'SELECT collector_id,heartbeat_at,connected,status,last_update_id,last_received_at_ms,bids,asks ' +
    'FROM dro_futures_depth_books WHERE symbol=$1 LIMIT 1', [symbol],
  );
  if (!result.rows.length) return {
    configured: true, symbol, healthy: false, connected: false, status: 'missing' as const,
    heartbeatAt: null, heartbeatAgeMs: null, lastUpdateId: null, lastReceivedAtMs: null,
    eventAgeMs: null, bids: [], asks: [], warnings: ['No persisted Futures depth heartbeat exists.'],
  };
  const row = result.rows[0];
  const heartbeatAt = Number(row.heartbeat_at);
  const lastReceivedAtMs = row.last_received_at_ms === null ? null : Number(row.last_received_at_ms);
  const heartbeatAgeMs = now - heartbeatAt;
  const eventAgeMs = lastReceivedAtMs === null ? null : now - lastReceivedAtMs;
  const connected = row.connected === true;
  const status = row.status === 'synchronized' ? 'synchronized' as const : 'recovery_required' as const;
  const parsedLevels = validatePersistedFuturesDepthLevels(row.bids, row.asks);
  const bids = parsedLevels.bids;
  const asks = parsedLevels.asks;
  const warnings: string[] = [];
  if (!parsedLevels.valid) warnings.push('Persisted order book levels are malformed, unordered, crossed or empty.');
  if (row.last_update_id === null || !Number.isSafeInteger(Number(row.last_update_id)) || Number(row.last_update_id) < 0) warnings.push('Persisted sequence ID is invalid.');
  if (lastReceivedAtMs === null || !Number.isSafeInteger(lastReceivedAtMs) || lastReceivedAtMs <= 0) warnings.push('Persisted local receipt timestamp is invalid.');
  if (!connected) warnings.push('Depth collector is disconnected.');
  if (!Number.isSafeInteger(heartbeatAt) || heartbeatAgeMs < 0 || heartbeatAgeMs > 15_000) warnings.push('Depth collector heartbeat is stale.');
  if (status !== 'synchronized') warnings.push('Depth sequence is not synchronized.');
  if (lastReceivedAtMs === null || eventAgeMs === null || eventAgeMs < 0 || eventAgeMs > 5_000) warnings.push('Depth stream evidence is stale or unavailable.');

  return {
    configured: true, symbol, collectorId: String(row.collector_id), healthy: warnings.length === 0,
    connected, status, heartbeatAt, heartbeatAgeMs,
    lastUpdateId: row.last_update_id === null ? null : Number(row.last_update_id),
    lastReceivedAtMs, eventAgeMs, bids, asks, warnings,
  };
}
