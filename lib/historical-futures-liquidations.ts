import { createHmac, timingSafeEqual } from 'node:crypto';
import { Pool } from 'pg';

export const LIQUIDATION_SOURCE_ID = 'binance-usdm-force-order-websocket';
const SOURCE_VERSION = 'binance-usdm-force-order-stream-v1';
const MAX_EVENTS_PER_BATCH = 2_000;
const MAX_ABS_PRICE = 100_000_000;
const MAX_QUANTITY = 1_000_000_000;

export type HistoricalLiquidationEvent = {
  symbol: string;
  orderId: string;
  eventTime: number;
  tradeTime: number;
  liquidationSide: 'LONG' | 'SHORT';
  orderSide: 'BUY' | 'SELL';
  orderType: string;
  averagePrice: number;
  lastFilledQuantity: number;
  lastFillNotional: number;
  cumulativeFilledQuantity: number;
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
const numeric = (value: unknown): number | null => {
  if (value === null || value === undefined || (typeof value === 'string' && !value.trim())) return null;
  const parsed = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(parsed) ? parsed : null;
};

export function verifyLiquidationBatchSignature(rawBody: string, signature: string | null, secret: string | undefined): boolean {
  if (!secret || !signature || !/^[a-f0-9]{64}$/i.test(signature)) return false;
  const expected = createHmac('sha256', secret).update(rawBody, 'utf8').digest();
  let supplied: Buffer;
  try { supplied = Buffer.from(signature, 'hex'); } catch { return false; }
  return supplied.length === expected.length && timingSafeEqual(supplied, expected);
}

/** Parses Binance USD-M <symbol>@forceOrder websocket envelopes.
 * The stream is a throttled liquidation snapshot, not a complete liquidation tape.
 */
export function parseBinanceLiquidationEvent(raw: unknown, now = Date.now()): HistoricalLiquidationEvent {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('Malformed Binance force-order envelope.');
  const envelope = raw as Record<string, unknown>;
  if (envelope.e !== 'forceOrder' || !envelope.o || typeof envelope.o !== 'object' || Array.isArray(envelope.o)) {
    throw new Error('Unsupported Binance liquidation event type.');
  }
  const order = envelope.o as Record<string, unknown>;
  const symbol = typeof order.s === 'string' ? order.s.toUpperCase() : '';
  const orderSide = order.S === 'SELL' ? 'SELL' : order.S === 'BUY' ? 'BUY' : null;
  const orderIdValue = order.i;
  const orderId = typeof orderIdValue === 'number' && Number.isSafeInteger(orderIdValue)
    ? String(orderIdValue) : typeof orderIdValue === 'string' && /^[0-9]{1,32}$/.test(orderIdValue) ? orderIdValue : '';
  const eventTime = numeric(envelope.E);
  const tradeTime = numeric(order.T);
  const averagePrice = numeric(order.ap);
  const lastFilledQuantity = numeric(order.l);
  const cumulativeFilledQuantity = numeric(order.z);
  const orderType = typeof order.o === 'string' ? order.o : '';
  if (!/^[A-Z0-9]{2,20}$/.test(symbol) || !orderSide || !orderId ||
      eventTime === null || tradeTime === null || !Number.isSafeInteger(eventTime) ||
      !Number.isSafeInteger(tradeTime) || eventTime < 0 || tradeTime < 0 ||
      eventTime > now || tradeTime > now || tradeTime > eventTime + 60_000 ||
      averagePrice === null || averagePrice <= 0 || averagePrice > MAX_ABS_PRICE ||
      lastFilledQuantity === null || lastFilledQuantity <= 0 || lastFilledQuantity > MAX_QUANTITY ||
      cumulativeFilledQuantity === null || cumulativeFilledQuantity < lastFilledQuantity ||
      cumulativeFilledQuantity > MAX_QUANTITY || !/^[A-Z_]{2,20}$/.test(orderType)) {
    throw new Error('Binance liquidation event failed symbol, time, side or execution-value validation.');
  }
  return {
    symbol, orderId, eventTime, tradeTime,
    liquidationSide: orderSide === 'SELL' ? 'LONG' : 'SHORT',
    orderSide, orderType, averagePrice, lastFilledQuantity,
    lastFillNotional: Number((averagePrice * lastFilledQuantity).toFixed(8)),
    cumulativeFilledQuantity,
  };
}

export function parseBinanceLiquidationBatch(raw: unknown, now = Date.now()): HistoricalLiquidationEvent[] {
  if (!Array.isArray(raw) || raw.length < 1 || raw.length > MAX_EVENTS_PER_BATCH) {
    throw new Error('Liquidation batch must contain between 1 and 2,000 events.');
  }
  const events = raw.map(item => parseBinanceLiquidationEvent(item, now));
  const keys = new Set<string>();
  for (const event of events) {
    const key = [event.symbol, event.orderId, event.tradeTime].join(':');
    if (keys.has(key)) throw new Error('Liquidation batch contains duplicate order executions.');
    keys.add(key);
  }
  return events.sort((a, b) => a.tradeTime - b.tradeTime || a.symbol.localeCompare(b.symbol) || a.orderId.localeCompare(b.orderId));
}

async function ensureSchema(db: Pool) {
  if (!schemaPromise) schemaPromise = db.query(`
    CREATE TABLE IF NOT EXISTS dro_historical_futures_liquidations (
      source_id TEXT NOT NULL, source_version TEXT NOT NULL, symbol TEXT NOT NULL,
      order_id TEXT NOT NULL, event_time BIGINT NOT NULL, trade_time BIGINT NOT NULL,
      liquidation_side TEXT NOT NULL CHECK (liquidation_side IN ('LONG','SHORT')),
      order_side TEXT NOT NULL CHECK (order_side IN ('BUY','SELL')),
      order_type TEXT NOT NULL, average_price DOUBLE PRECISION NOT NULL,
      last_filled_quantity DOUBLE PRECISION NOT NULL, last_fill_notional DOUBLE PRECISION NOT NULL,
      cumulative_filled_quantity DOUBLE PRECISION NOT NULL,
      ingested_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY (source_id, symbol, order_id, trade_time)
    );
    CREATE INDEX IF NOT EXISTS dro_historical_futures_liquidations_lookup_idx
      ON dro_historical_futures_liquidations (symbol, trade_time);
  `).then(() => undefined).catch(error => { schemaPromise = null; throw error; });
  await schemaPromise;
}

export async function persistHistoricalLiquidationEvents(events: HistoricalLiquidationEvent[]) {
  if (!Array.isArray(events) || events.length < 1 || events.length > MAX_EVENTS_PER_BATCH) {
    throw new Error('Invalid liquidation persistence batch size.');
  }
  const now = Date.now();
  for (const event of events) {
    const parsed = parseBinanceLiquidationEvent({
      e: 'forceOrder', E: event.eventTime, o: {
        s: event.symbol, S: event.orderSide, i: event.orderId, T: event.tradeTime,
        ap: event.averagePrice, l: event.lastFilledQuantity, z: event.cumulativeFilledQuantity, o: event.orderType,
      },
    }, now);
    if (parsed.liquidationSide !== event.liquidationSide ||
        Math.abs(parsed.lastFillNotional - event.lastFillNotional) > 1e-7) {
      throw new Error('Liquidation persistence batch failed derived-field integrity validation.');
    }
  }
  const db = database();
  if (!db) return { configured: false, persisted: 0 };
  await ensureSchema(db);
  const client = await db.connect();
  let persisted = 0;
  try {
    await client.query('BEGIN');
    for (let offset = 0; offset < events.length; offset += 200) {
      const batch = events.slice(offset, offset + 200);
      const values: unknown[] = [];
      const rows = batch.map((event, index) => {
        const base = index * 13;
        values.push(LIQUIDATION_SOURCE_ID, SOURCE_VERSION, event.symbol, event.orderId, event.eventTime,
          event.tradeTime, event.liquidationSide, event.orderSide, event.orderType, event.averagePrice,
          event.lastFilledQuantity, event.lastFillNotional, event.cumulativeFilledQuantity);
        return '(' + Array.from({ length: 13 }, (_, field) => '$' + (base + field + 1)).join(',') + ')';
      });
      const result = await client.query(
        'INSERT INTO dro_historical_futures_liquidations ' +
        '(source_id,source_version,symbol,order_id,event_time,trade_time,liquidation_side,order_side,order_type,average_price,last_filled_quantity,last_fill_notional,cumulative_filled_quantity) VALUES ' +
        rows.join(',') +
        ' ON CONFLICT (source_id,symbol,order_id,trade_time) DO UPDATE SET source_version=EXCLUDED.source_version,' +
        ' event_time=EXCLUDED.event_time,liquidation_side=EXCLUDED.liquidation_side,order_side=EXCLUDED.order_side,' +
        ' order_type=EXCLUDED.order_type,average_price=EXCLUDED.average_price,last_filled_quantity=EXCLUDED.last_filled_quantity,' +
        ' last_fill_notional=EXCLUDED.last_fill_notional,cumulative_filled_quantity=EXCLUDED.cumulative_filled_quantity,ingested_at=NOW()' +
        ' WHERE (dro_historical_futures_liquidations.average_price,dro_historical_futures_liquidations.last_filled_quantity,' +
        ' dro_historical_futures_liquidations.cumulative_filled_quantity) IS DISTINCT FROM ' +
        '(EXCLUDED.average_price,EXCLUDED.last_filled_quantity,EXCLUDED.cumulative_filled_quantity)',
        values,
      );
      persisted += result.rowCount ?? 0;
    }
    await client.query('COMMIT');
    return { configured: true, persisted };
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally { client.release(); }
}


export type StoredLiquidationWindow = {
  symbol: string;
  startTime: number;
  endTime: number;
  limit?: number;
};

/**
 * Loads only persisted snapshots for one symbol and bounded time window.
 * Returned rows are NOT a complete liquidation tape; forceOrder is throttled.
 */
export async function loadStoredHistoricalLiquidationEvents(input: StoredLiquidationWindow) {
  const symbol = input.symbol.trim().toUpperCase();
  const now = Date.now();
  const limit = input.limit ?? 5_000;
  if (!/^[A-Z0-9]{2,20}$/.test(symbol) ||
      !Number.isSafeInteger(input.startTime) || !Number.isSafeInteger(input.endTime) ||
      input.startTime < 0 || input.endTime <= input.startTime || input.endTime > now ||
      input.endTime - input.startTime > 24 * 60 * 60_000 ||
      !Number.isSafeInteger(limit) || limit < 1 || limit > 5_000) {
    throw new Error('Invalid stored liquidation query; use a maximum 24-hour window and at most 5,000 rows.');
  }
  const db = database();
  if (!db) return {
    configured: false as const, symbol, events: [] as HistoricalLiquidationEvent[],
    coverage: { requestedStart: input.startTime, requestedEnd: input.endTime, returned: 0,
      earliestObserved: null, latestObserved: null, completeHistoricalCoverage: false as const },
    caveat: 'Binance forceOrder is a throttled snapshot stream, not a complete historical liquidation tape.',
  };
  await ensureSchema(db);
  const result = await db.query(
    'SELECT symbol,order_id,event_time,trade_time,liquidation_side,order_side,order_type,average_price,' +
    'last_filled_quantity,last_fill_notional,cumulative_filled_quantity ' +
    'FROM dro_historical_futures_liquidations WHERE source_id=$1 AND source_version=$2 AND symbol=$3 ' +
    'AND trade_time >= $4 AND trade_time <= $5 ORDER BY trade_time DESC LIMIT $6',
    [LIQUIDATION_SOURCE_ID, SOURCE_VERSION, symbol, input.startTime, input.endTime, limit],
  );
  const events = result.rows.map(row => {
    const event: HistoricalLiquidationEvent = {
      symbol: String(row.symbol), orderId: String(row.order_id),
      eventTime: Number(row.event_time), tradeTime: Number(row.trade_time),
      liquidationSide: row.liquidation_side === 'LONG' ? 'LONG' : 'SHORT',
      orderSide: row.order_side === 'BUY' ? 'BUY' : 'SELL',
      orderType: String(row.order_type), averagePrice: Number(row.average_price),
      lastFilledQuantity: Number(row.last_filled_quantity),
      lastFillNotional: Number(row.last_fill_notional),
      cumulativeFilledQuantity: Number(row.cumulative_filled_quantity),
    };
    const parsed = parseBinanceLiquidationEvent({
      e: 'forceOrder', E: event.eventTime, o: {
        s: event.symbol, S: event.orderSide, i: event.orderId, T: event.tradeTime,
        ap: event.averagePrice, l: event.lastFilledQuantity, z: event.cumulativeFilledQuantity, o: event.orderType,
      },
    }, now);
    if (parsed.liquidationSide !== event.liquidationSide ||
        Math.abs(parsed.lastFillNotional - event.lastFillNotional) > 1e-7) {
      throw new Error('Stored liquidation row failed integrity validation.');
    }
    return event;
  }).reverse();
  const timestamps = events.map(event => event.tradeTime);
  return {
    configured: true as const, symbol, events,
    coverage: {
      requestedStart: input.startTime, requestedEnd: input.endTime, returned: events.length,
      earliestObserved: timestamps[0] ?? null, latestObserved: timestamps[timestamps.length - 1] ?? null,
      completeHistoricalCoverage: false as const,
    },
    caveat: 'Observed stream snapshots only. Missing timestamps and empty windows must never be interpreted as zero liquidations.',
  };
}
