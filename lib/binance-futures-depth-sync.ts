import type { OrderBookLevel } from './market-advanced';

export type BinanceFuturesDepthEvent = {
  U: number;
  u: number;
  pu: number;
  bids: OrderBookLevel[];
  asks: OrderBookLevel[];
  eventTime: number | null;
};

export type BinanceDepthSnapshot = {
  lastUpdateId: number;
  bids: OrderBookLevel[];
  asks: OrderBookLevel[];
};

export type DepthSyncStatus = 'buffering' | 'awaiting_snapshot' | 'synchronized' | 'recovery_required';

export type DepthSyncView = {
  status: DepthSyncStatus;
  lastUpdateId: number | null;
  bids: OrderBookLevel[];
  asks: OrderBookLevel[];
  bufferedEvents: number;
  reason: string | null;
  lastReceivedAtMs: number | null;
};

const DEFAULT_MAX_BUFFERED_EVENTS = 2_000;
const DEFAULT_MAX_LEVELS = 1_000;

function finiteInteger(value: unknown): number | null {
  const parsed = typeof value === 'number' ? value : Number(value);
  return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : null;
}

function parseChanges(value: unknown): OrderBookLevel[] | null {
  if (!Array.isArray(value)) return null;
  const levels: OrderBookLevel[] = [];
  for (const row of value) {
    if (!Array.isArray(row) || row.length < 2) return null;
    if ((typeof row[0] === 'string' && !row[0].trim()) || (typeof row[1] === 'string' && !row[1].trim())) return null;
    const price = Number(row[0]);
    const quantity = Number(row[1]);
    if (!Number.isFinite(price) || price <= 0 || !Number.isFinite(quantity) || quantity < 0) return null;
    levels.push({ price, quantity });
  }
  return levels;
}

/** Parse a raw USD-M Futures diff-depth event. Zero quantity is a valid delete instruction. */
export function parseBinanceFuturesDepthEvent(payload: unknown): BinanceFuturesDepthEvent {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new Error('Depth event must be an object.');
  }
  const row = payload as Record<string, unknown>;
  const U = finiteInteger(row.U);
  const u = finiteInteger(row.u);
  const pu = finiteInteger(row.pu);
  const bids = parseChanges(row.b);
  const asks = parseChanges(row.a);
  const eventTime = finiteInteger(row.E);
  if (U === null || u === null || pu === null || U > u || bids === null || asks === null) {
    throw new Error('Depth event has invalid sequence IDs or price-level changes.');
  }
  return { U, u, pu, bids, asks, eventTime };
}

/**
 * Pure in-memory USD-M Futures local-book synchronizer.
 * A snapshot alone is never marked synchronized: a bridging diff event is required.
 * Any sequence discontinuity or crossed result invalidates the book and requires a fresh snapshot.
 */
export class BinanceFuturesDepthSynchronizer {
  private status: DepthSyncStatus = 'buffering';
  private lastUpdateId: number | null = null;
  private bids = new Map<number, number>();
  private asks = new Map<number, number>();
  private buffer: BinanceFuturesDepthEvent[] = [];
  private reason: string | null = null;
  private lastReceivedAtMs: number | null = null;
  private readonly maxBufferedEvents: number;
  private readonly maxLevels: number;

  constructor(options: { maxBufferedEvents?: number; maxLevels?: number } = {}) {
    this.maxBufferedEvents = options.maxBufferedEvents ?? DEFAULT_MAX_BUFFERED_EVENTS;
    this.maxLevels = options.maxLevels ?? DEFAULT_MAX_LEVELS;
    if (!Number.isSafeInteger(this.maxBufferedEvents) || this.maxBufferedEvents < 1 ||
        !Number.isSafeInteger(this.maxLevels) || this.maxLevels < 1) {
      throw new Error('Depth synchronizer limits must be positive safe integers.');
    }
  }

  push(payload: unknown, receivedAtMs = Date.now()): DepthSyncView {
    let event: BinanceFuturesDepthEvent;
    try {
      event = parseBinanceFuturesDepthEvent(payload);
    } catch (error) {
      return this.invalidate(error instanceof Error ? error.message : 'Malformed depth event.');
    }

    if (!Number.isFinite(receivedAtMs) || receivedAtMs <= 0) return this.invalidate('Invalid local depth-event receipt timestamp.');
    if (this.status === 'recovery_required') return this.view();
    this.lastReceivedAtMs = receivedAtMs;
    if (this.status !== 'synchronized') {
      if (this.buffer.length >= this.maxBufferedEvents) {
        return this.invalidate('Depth event buffer limit exceeded; a new snapshot is required.');
      }
      this.buffer.push(event);
      if (this.lastUpdateId !== null) {
        this.status = 'awaiting_snapshot';
        this.processBufferedAfterSnapshot();
      }
      return this.view();
    }

    this.applyIncremental(event);
    return this.view();
  }

  applySnapshot(snapshot: BinanceDepthSnapshot, receivedAtMs = Date.now()): DepthSyncView {
    if (!Number.isFinite(receivedAtMs) || receivedAtMs <= 0) return this.invalidate('Invalid local snapshot receipt timestamp.');
    if (!snapshot || !Number.isSafeInteger(snapshot.lastUpdateId) || snapshot.lastUpdateId < 0 ||
        !Array.isArray(snapshot.bids) || !Array.isArray(snapshot.asks) ||
        snapshot.bids.length === 0 || snapshot.asks.length === 0) {
      return this.invalidate('Snapshot is malformed or incomplete.');
    }
    const nextBids = this.levelMap(snapshot.bids);
    const nextAsks = this.levelMap(snapshot.asks);
    if (!nextBids || !nextAsks || !this.isBookValid(nextBids, nextAsks)) {
      return this.invalidate('Snapshot contains invalid levels or a crossed/locked book.');
    }

    this.bids = nextBids;
    this.asks = nextAsks;
    this.lastUpdateId = snapshot.lastUpdateId;
    this.lastReceivedAtMs = receivedAtMs;
    this.status = 'awaiting_snapshot';
    this.reason = null;
    this.buffer = this.buffer.filter(event => event.u > snapshot.lastUpdateId);
    this.processBufferedAfterSnapshot();
    return this.view();
  }

  /** Explicitly discard all state before reconnecting and fetching a fresh snapshot. */
  reset(): DepthSyncView {
    this.status = 'buffering';
    this.lastUpdateId = null;
    this.lastReceivedAtMs = null;
    this.bids.clear();
    this.asks.clear();
    this.buffer = [];
    this.reason = null;
    return this.view();
  }

  /** Mark the local book unusable when its last stream/snapshot receipt exceeds the freshness budget. */
  checkFreshness(nowMs = Date.now(), maxAgeMs = 5_000): DepthSyncView {
    if (!Number.isFinite(nowMs) || !Number.isFinite(maxAgeMs) || maxAgeMs < 0) {
      return this.invalidate('Invalid depth freshness-check parameters.');
    }
    if (this.status !== 'synchronized' || this.lastReceivedAtMs === null) return this.view();
    const ageMs = nowMs - this.lastReceivedAtMs;
    if (ageMs < 0 || ageMs > maxAgeMs) {
      return this.invalidate(ageMs < 0 ? 'Depth receipt timestamp is in the future.' : 'Depth stream is stale; a fresh snapshot and stream synchronization are required.');
    }
    return this.view();
  }

  view(): DepthSyncView {
    return {
      status: this.status,
      lastUpdateId: this.lastUpdateId,
      bids: [...this.bids.entries()].map(([price, quantity]) => ({ price, quantity }))
        .sort((a, b) => b.price - a.price).slice(0, this.maxLevels),
      asks: [...this.asks.entries()].map(([price, quantity]) => ({ price, quantity }))
        .sort((a, b) => a.price - b.price).slice(0, this.maxLevels),
      bufferedEvents: this.buffer.length,
      reason: this.reason,
      lastReceivedAtMs: this.lastReceivedAtMs,
    };
  }

  private processBufferedAfterSnapshot(): void {
    while (this.buffer.length && this.status !== 'recovery_required') {
      const event = this.buffer[0];
      if (this.lastUpdateId === null) return;
      if (event.u <= this.lastUpdateId) {
        this.buffer.shift();
        continue;
      }
      // Binance USD-M bootstrap rule: first applied event must span snapshot lastUpdateId.
      if (this.status !== 'synchronized') {
        if (event.U > this.lastUpdateId || event.u < this.lastUpdateId) {
          this.invalidate('No diff event bridges the snapshot update ID; fetch a fresh snapshot.');
          return;
        }
        this.buffer.shift();
        this.applyIncremental(event, true);
        continue;
      }
      this.buffer.shift();
      this.applyIncremental(event);
    }
  }

  private applyIncremental(event: BinanceFuturesDepthEvent, isBootstrap = false): void {
    if (this.lastUpdateId === null) {
      this.invalidate('Cannot apply a diff event before a valid snapshot.');
      return;
    }
    if (isBootstrap) {
      if (!(event.U <= this.lastUpdateId && event.u >= this.lastUpdateId)) {
        this.invalidate('First diff event does not bridge the snapshot update ID.');
        return;
      }
    } else if (event.pu !== this.lastUpdateId) {
      this.invalidate('Depth sequence gap detected (pu does not match the previous u).');
      return;
    }

    this.applyChanges(this.bids, event.bids);
    this.applyChanges(this.asks, event.asks);
    if (!this.isBookValid(this.bids, this.asks)) {
      this.invalidate('Incremental update produced a crossed or locked order book.');
      return;
    }
    this.lastUpdateId = event.u;
    this.status = 'synchronized';
    this.reason = null;
  }

  private levelMap(levels: OrderBookLevel[]): Map<number, number> | null {
    const result = new Map<number, number>();
    for (const level of levels) {
      if (!level || !Number.isFinite(level.price) || level.price <= 0 ||
          !Number.isFinite(level.quantity) || level.quantity <= 0) return null;
      result.set(level.price, level.quantity);
    }
    return result;
  }

  private applyChanges(book: Map<number, number>, changes: OrderBookLevel[]): void {
    for (const { price, quantity } of changes) {
      if (quantity === 0) book.delete(price);
      else book.set(price, quantity);
    }
    if (book.size > this.maxLevels * 4) {
      const ordered = [...book.entries()].sort((a, b) => book === this.bids ? b[0] - a[0] : a[0] - b[0]);
      book.clear();
      for (const [price, quantity] of ordered.slice(0, this.maxLevels * 2)) book.set(price, quantity);
    }
  }

  private isBookValid(bids: Map<number, number>, asks: Map<number, number>): boolean {
    if (!bids.size || !asks.size) return false;
    const bestBid = Math.max(...bids.keys());
    const bestAsk = Math.min(...asks.keys());
    return Number.isFinite(bestBid) && Number.isFinite(bestAsk) && bestBid < bestAsk;
  }

  private invalidate(reason: string): DepthSyncView {
    this.status = 'recovery_required';
    this.reason = reason;
    this.lastUpdateId = null;
    this.lastReceivedAtMs = null;
    this.bids.clear();
    this.asks.clear();
    this.buffer = [];
    return this.view();
  }
}
