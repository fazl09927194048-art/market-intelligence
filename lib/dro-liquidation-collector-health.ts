import { Pool } from 'pg';
import { verifyLiquidationBatchSignature } from './historical-futures-liquidations';

export type LiquidationCollectorHeartbeat = {
  collectorId: string;
  at: number;
  connected: boolean;
  queueDepth: number;
  received: number;
  rejected: number;
  symbols: Array<{ symbol: string; received: number; lastEventAt: number | null }>;
};

export type StoredLiquidationCollectorHealth = {
  configured: boolean;
  collectorId: string | null;
  connected: boolean;
  lastHeartbeatAt: number | null;
  queueDepth: number | null;
  receivedEvents: number;
  rejectedEvents: number;
  symbol: string;
  symbolReceivedEvents: number;
  lastEventAt: number | null;
  heartbeatAgeMs: number | null;
  eventAgeMs: number | null;
  healthy: boolean;
  warnings: string[];
};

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
export function parseLiquidationCollectorHeartbeat(raw: unknown, now = Date.now()): LiquidationCollectorHeartbeat {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('Malformed collector heartbeat.');
  const value = raw as Record<string, unknown>;
  const collectorId = typeof value.collectorId === 'string' ? value.collectorId.trim() : '';
  if (!/^[a-zA-Z0-9._-]{1,80}$/.test(collectorId) ||
      !Number.isSafeInteger(value.at) || (value.at as number) > now + 5_000 ||
      now - (value.at as number) > 5 * 60_000 ||
      typeof value.connected !== 'boolean' ||
      !Number.isSafeInteger(value.queueDepth) || (value.queueDepth as number) < 0 || (value.queueDepth as number) > 20_000 ||
      !Number.isSafeInteger(value.received) || (value.received as number) < 0 ||
      !Number.isSafeInteger(value.rejected) || (value.rejected as number) < 0 ||
      !Array.isArray(value.symbols) || value.symbols.length < 1 || value.symbols.length > 100) {
    throw new Error('Collector heartbeat failed identity, timestamp or counter validation.');
  }
  const seen = new Set<string>();
  const symbols = value.symbols.map((entry) => {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) throw new Error('Malformed per-symbol collector heartbeat.');
    const row = entry as Record<string, unknown>;
    const symbol = typeof row.symbol === 'string' ? row.symbol.toUpperCase() : '';
    if (!/^[A-Z0-9]{2,20}$/.test(symbol) || seen.has(symbol) ||
        !Number.isSafeInteger(row.received) || (row.received as number) < 0 ||
        !(row.lastEventAt === null || (Number.isSafeInteger(row.lastEventAt) &&
          (row.lastEventAt as number) >= 0 && (row.lastEventAt as number) <= (value.at as number) + 5_000))) {
      throw new Error('Per-symbol collector heartbeat failed validation.');
    }
    seen.add(symbol);
    return { symbol, received: row.received as number, lastEventAt: row.lastEventAt as number | null };
  });
  return {
    collectorId, at: value.at as number, connected: value.connected,
    queueDepth: value.queueDepth as number, received: value.received as number,
    rejected: value.rejected as number, symbols,
  };
}
async function ensureSchema(db: Pool) {
  if (!schemaPromise) schemaPromise = db.query(`
    CREATE TABLE IF NOT EXISTS dro_liquidation_collector_heartbeats (
      collector_id TEXT PRIMARY KEY, heartbeat_at BIGINT NOT NULL,
      connected BOOLEAN NOT NULL, queue_depth INTEGER NOT NULL,
      received_events BIGINT NOT NULL, rejected_events BIGINT NOT NULL,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE TABLE IF NOT EXISTS dro_liquidation_collector_symbol_health (
      collector_id TEXT NOT NULL, symbol TEXT NOT NULL,
      received_events BIGINT NOT NULL, last_event_at BIGINT NULL,
      heartbeat_at BIGINT NOT NULL, updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY (collector_id, symbol)
    );
    CREATE INDEX IF NOT EXISTS dro_liquidation_collector_symbol_health_lookup_idx
      ON dro_liquidation_collector_symbol_health (symbol, heartbeat_at DESC);
  `).then(() => undefined).catch(error => { schemaPromise = null; throw error; });
  await schemaPromise;
}

export async function persistLiquidationCollectorHeartbeat(raw: unknown, now = Date.now()) {
  const heartbeat = parseLiquidationCollectorHeartbeat(raw, now);
  const db = database();
  if (!db) return { configured: false as const, symbolsPersisted: 0 };
  await ensureSchema(db);
  const client = await db.connect();
  try {
    await client.query('BEGIN');
    await client.query(
      'INSERT INTO dro_liquidation_collector_heartbeats ' +
      '(collector_id,heartbeat_at,connected,queue_depth,received_events,rejected_events) VALUES ($1,$2,$3,$4,$5,$6) ' +
      'ON CONFLICT (collector_id) DO UPDATE SET heartbeat_at=EXCLUDED.heartbeat_at,connected=EXCLUDED.connected,' +
      'queue_depth=EXCLUDED.queue_depth,received_events=EXCLUDED.received_events,rejected_events=EXCLUDED.rejected_events,updated_at=NOW() ' +
      'WHERE EXCLUDED.heartbeat_at >= dro_liquidation_collector_heartbeats.heartbeat_at',
      [heartbeat.collectorId, heartbeat.at, heartbeat.connected, heartbeat.queueDepth, heartbeat.received, heartbeat.rejected],
    );
    for (const item of heartbeat.symbols) {
      await client.query(
        'INSERT INTO dro_liquidation_collector_symbol_health ' +
        '(collector_id,symbol,received_events,last_event_at,heartbeat_at) VALUES ($1,$2,$3,$4,$5) ' +
        'ON CONFLICT (collector_id,symbol) DO UPDATE SET received_events=EXCLUDED.received_events,' +
        'last_event_at=EXCLUDED.last_event_at,heartbeat_at=EXCLUDED.heartbeat_at,updated_at=NOW() ' +
        'WHERE EXCLUDED.heartbeat_at >= dro_liquidation_collector_symbol_health.heartbeat_at',
        [heartbeat.collectorId, item.symbol, item.received, item.lastEventAt, heartbeat.at],
      );
    }
    await client.query('COMMIT');
    return { configured: true as const, symbolsPersisted: heartbeat.symbols.length };
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally { client.release(); }
}

export async function loadStoredLiquidationCollectorHealth(input: {
  symbol: string; now?: number; collectorId?: string;
}): Promise<StoredLiquidationCollectorHealth> {
  const symbol = input.symbol.trim().toUpperCase();
  const now = input.now ?? Date.now();
  if (!/^[A-Z0-9]{2,20}$/.test(symbol) || !Number.isSafeInteger(now) || now < 0 ||
      (input.collectorId !== undefined && !/^[a-zA-Z0-9._-]{1,80}$/.test(input.collectorId))) {
    throw new Error('Invalid collector health lookup.');
  }
  const db = database();
  if (!db) return {
    configured: false, collectorId: null, connected: false, lastHeartbeatAt: null,
    queueDepth: null, receivedEvents: 0, rejectedEvents: 0, symbol,
    symbolReceivedEvents: 0, lastEventAt: null, heartbeatAgeMs: null, eventAgeMs: null,
    healthy: false, warnings: ['DATABASE_URL is not configured; collector health cannot be verified.'],
  };
  await ensureSchema(db);
  const result = await db.query(
    'SELECT h.collector_id,h.heartbeat_at,h.connected,h.queue_depth,h.received_events,h.rejected_events,' +
    's.received_events AS symbol_received_events,s.last_event_at ' +
    'FROM dro_liquidation_collector_heartbeats h JOIN dro_liquidation_collector_symbol_health s ' +
    'ON s.collector_id=h.collector_id AND s.heartbeat_at=h.heartbeat_at ' +
    'WHERE s.symbol=$1 AND ($2::text IS NULL OR h.collector_id=$2) ' +
    'ORDER BY h.heartbeat_at DESC LIMIT 1',
    [symbol, input.collectorId ?? null],
  );
  if (!result.rows.length) return {
    configured: true, collectorId: null, connected: false, lastHeartbeatAt: null,
    queueDepth: null, receivedEvents: 0, rejectedEvents: 0, symbol,
    symbolReceivedEvents: 0, lastEventAt: null, heartbeatAgeMs: null, eventAgeMs: null,
    healthy: false, warnings: ['No persisted heartbeat exists for this symbol.'],
  };
  const row = result.rows[0];
  const lastHeartbeatAt = Number(row.heartbeat_at);
  const lastEventAt = row.last_event_at === null ? null : Number(row.last_event_at);
  const heartbeatAgeMs = now - lastHeartbeatAt;
  const eventAgeMs = lastEventAt === null ? null : now - lastEventAt;
  const connected = row.connected === true;
  const queueDepth = Number(row.queue_depth);
  const warnings: string[] = [];
  if (!connected) warnings.push('Collector reports disconnected.');
  if (!Number.isSafeInteger(lastHeartbeatAt) || heartbeatAgeMs < 0 || heartbeatAgeMs > 90_000) warnings.push('Collector heartbeat is stale.');
  if (!Number.isSafeInteger(queueDepth) || queueDepth < 0 || queueDepth >= 15_000) warnings.push('Collector queue is unsafe or backlogged.');
  if (lastEventAt === null || !Number.isSafeInteger(lastEventAt) || eventAgeMs === null || eventAgeMs < 0 || eventAgeMs > 30 * 60_000) {
    warnings.push('No recent event has been observed for this symbol; this is not evidence of zero liquidations.');
  }
  return {
    configured: true, collectorId: String(row.collector_id), connected, lastHeartbeatAt,
    queueDepth, receivedEvents: Number(row.received_events), rejectedEvents: Number(row.rejected_events),
    symbol, symbolReceivedEvents: Number(row.symbol_received_events), lastEventAt,
    heartbeatAgeMs, eventAgeMs, healthy: warnings.length === 0, warnings,
  };
}

/** Authenticates the exact raw JSON body with the collector's HMAC secret. */
export function verifyCollectorHeartbeatSignature(rawBody: string, signature: string | null, secret: string | undefined) {
  return verifyLiquidationBatchSignature(rawBody, signature, secret);
}
