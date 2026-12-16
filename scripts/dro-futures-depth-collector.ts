import { createHmac } from 'node:crypto';
import { BinanceFuturesDepthSynchronizer } from '../lib/binance-futures-depth-sync';
import { reconnectDelayMs, shouldResetReconnectAttempts } from '../lib/connection-resilience';

const MAX_LEVELS_TO_PUBLISH = 100;
const SNAPSHOT_TIMEOUT_MS = 8_000;
const PUBLISH_INTERVAL_MS = 6_000;
const FRESHNESS_BUDGET_MS = 5_000;
const CONNECT_TIMEOUT_MS = 10_000;
const STABLE_CONNECTION_WINDOW_MS = 30_000;

function log(event: string, details: Record<string, unknown> = {}) {
  process.stdout.write(JSON.stringify({
    component: 'dro-futures-depth-collector', event, at: new Date().toISOString(), ...details,
  }) + '\n');
}

function requiredSecret(name: string, minLength: number): string {
  const value = process.env[name]?.trim() || '';
  if (value.length < minLength) throw new Error(`${name} must be configured and contain at least ${minLength} characters.`);
  return value;
}

function parseSymbols(): string[] {
  const symbols = [...new Set((process.env.DRO_FUTURES_DEPTH_SYMBOLS || 'BTCUSDT,ETHUSDT')
    .split(',').map(value => value.trim().toUpperCase()).filter(Boolean))];
  if (!symbols.length || symbols.length > 20 || symbols.some(symbol => !/^[A-Z0-9]{2,20}$/.test(symbol))) {
    throw new Error('DRO_FUTURES_DEPTH_SYMBOLS must contain 1–20 comma-separated Binance symbols.');
  }
  return symbols;
}

function parseSnapshot(raw: unknown) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('Malformed Binance Futures depth snapshot.');
  const row = raw as Record<string, unknown>;
  if (!Number.isSafeInteger(row.lastUpdateId) || (row.lastUpdateId as number) < 0 ||
      !Array.isArray(row.bids) || !Array.isArray(row.asks)) throw new Error('Invalid Binance Futures depth snapshot schema.');
  const parseSide = (value: unknown) => {
    if (!Array.isArray(value) || !value.length) throw new Error('Depth snapshot side is empty.');
    return value.map(level => {
      if (!Array.isArray(level) || level.length < 2 ||
          (typeof level[0] === 'string' && !level[0].trim()) ||
          (typeof level[1] === 'string' && !level[1].trim())) throw new Error('Malformed snapshot price level.');
      const price = Number(level[0]);
      const quantity = Number(level[1]);
      if (!Number.isFinite(price) || price <= 0 || !Number.isFinite(quantity) || quantity <= 0) {
        throw new Error('Snapshot price levels must be positive finite values.');
      }
      return { price, quantity };
    });
  };
  return { lastUpdateId: row.lastUpdateId as number, bids: parseSide(row.bids), asks: parseSide(row.asks) };
}

async function main() {
  if (typeof globalThis.WebSocket !== 'function') {
    throw new Error('DRO Futures depth worker requires Node.js 22+ with the built-in WebSocket global.');
  }
  const symbols = parseSymbols();
  const token = requiredSecret('DRO_LEARNING_TOKEN', 24);
  const signingSecret = requiredSecret('DRO_LIQUIDATION_INGEST_SECRET', 32);
  const collectorId = (process.env.DRO_FUTURES_DEPTH_COLLECTOR_ID || 'render-futures-depth-collector').trim();
  if (!/^[a-zA-Z0-9._-]{1,80}$/.test(collectorId)) throw new Error('DRO_FUTURES_DEPTH_COLLECTOR_ID is invalid.');
  const ingestUrl = new URL(
    process.env.DRO_FUTURES_DEPTH_INGEST_URL ||
      'https://market-intelligence-840b.onrender.com/api/market/depth/ingest',
  );
  if (ingestUrl.protocol !== 'https:' && ingestUrl.hostname !== 'localhost') {
    throw new Error('DRO_FUTURES_DEPTH_INGEST_URL must use HTTPS.');
  }

  const books = new Map<string, BinanceFuturesDepthSynchronizer>(symbols.map(symbol => [symbol, new BinanceFuturesDepthSynchronizer({ maxBufferedEvents: 2_000, maxLevels: 1_000 })] as const));
  let socket: WebSocket | null = null;
  let reconnectTimer: NodeJS.Timeout | null = null;
  let connectTimer: NodeJS.Timeout | null = null;
  let stableTimer: NodeJS.Timeout | null = null;
  let reconnectAttempt = 0;
  const bootstrapping = new Map<string, WebSocket>();
  let stopped = false;
  let received = 0;
  let rejected = 0;
  let published = 0;
  let publishing = false;

  const streamNames = symbols.map(symbol => `${symbol.toLowerCase()}@depth@100ms`);
  const wsUrl = `wss://fstream.binance.com/stream?streams=${streamNames.join('/')}`;

  function forceReconnect(reason: string) {
    log('stream_recovery_required', { reason });
    socket?.close(1012, 'Depth synchronization recovery required');
  }

  async function bootstrap(symbol: string, current: WebSocket) {
    if (bootstrapping.get(symbol) === current) return;
    bootstrapping.set(symbol, current);
    try {
      const response = await fetch(`https://fapi.binance.com/fapi/v1/depth?symbol=${symbol}&limit=1000`, {
        cache: 'no-store', signal: AbortSignal.timeout(SNAPSHOT_TIMEOUT_MS),
      });
      if (!response.ok) throw new Error(`Binance snapshot returned HTTP ${response.status}.`);
      const snapshot = parseSnapshot(await response.json());
      if (socket !== current || current.readyState !== WebSocket.OPEN || stopped) return;
      const view = books.get(symbol)!.applySnapshot(snapshot, Date.now());
      if (view.status === 'recovery_required') {
        forceReconnect(`${symbol}: ${view.reason || 'snapshot synchronization failed'}`);
        return;
      }
      log('snapshot_applied', { symbol, status: view.status, bufferedEvents: view.bufferedEvents });
    } catch (error) {
      log('snapshot_error', { symbol, message: error instanceof Error ? error.message : 'unknown' });
      if (socket === current) forceReconnect(`${symbol}: snapshot request failed`);
    } finally {
      if (bootstrapping.get(symbol) === current) bootstrapping.delete(symbol);
    }
  }

  function connect() {
    if (stopped) return;
    for (const book of books.values()) book.reset();
    const current = new WebSocket(wsUrl);
    socket = current;
    connectTimer = setTimeout(() => {
      if (socket === current && current.readyState === WebSocket.CONNECTING) {
        log('stream_connect_timeout', { timeoutMs: CONNECT_TIMEOUT_MS });
        current.close(1001, 'Depth stream connection timeout');
      }
    }, CONNECT_TIMEOUT_MS);
    current.addEventListener('open', () => {
      if (socket !== current) return;
      if (connectTimer) clearTimeout(connectTimer);
      connectTimer = null;
      const openedAt = Date.now();
      if (stableTimer) clearTimeout(stableTimer);
      stableTimer = setTimeout(() => {
        if (socket === current && current.readyState === WebSocket.OPEN &&
            shouldResetReconnectAttempts(Date.now() - openedAt, STABLE_CONNECTION_WINDOW_MS)) {
          reconnectAttempt = 0;
          log('stream_connection_stable', { stableForMs: Date.now() - openedAt });
        }
      }, STABLE_CONNECTION_WINDOW_MS);
      log('stream_connected', { symbols, reconnectAttempt });
      for (const symbol of symbols) void bootstrap(symbol, current);
    });
    current.addEventListener('message', event => {
      if (socket !== current || stopped) return;
      try {
        const envelope: unknown = JSON.parse(String(event.data));
        if (!envelope || typeof envelope !== 'object' || Array.isArray(envelope)) throw new Error('Malformed combined-stream envelope.');
        const data = (envelope as Record<string, unknown>).data;
        if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('Combined-stream event data is missing.');
        const row = data as Record<string, unknown>;
        const symbol = typeof row.s === 'string' ? row.s.toUpperCase() : '';
        const synchronizer = books.get(symbol);
        if (!synchronizer) throw new Error('Depth event symbol is not in the worker allowlist.');
        const view = synchronizer.push(row, Date.now());
        received++;
        if (view.status === 'recovery_required') {
          rejected++;
          forceReconnect(`${symbol}: ${view.reason || 'sequence validation failed'}`);
        }
      } catch (error) {
        rejected++;
        forceReconnect(error instanceof Error ? error.message : 'Malformed depth stream event.');
      }
    });
    current.addEventListener('error', () => log('stream_error'));
    current.addEventListener('close', event => {
      if (connectTimer) clearTimeout(connectTimer);
      connectTimer = null;
      if (stableTimer) clearTimeout(stableTimer);
      stableTimer = null;
      if (socket !== current || stopped) return;
      socket = null;
      for (const book of books.values()) book.reset();
      reconnectAttempt++;
      const delay = reconnectDelayMs(reconnectAttempt);
      log('stream_disconnected', { code: event.code, reconnectAttempt, reconnectInMs: delay });
      reconnectTimer = setTimeout(() => { reconnectTimer = null; connect(); }, delay);
    });
  }

  async function publishHeartbeat() {
    if (publishing || stopped) return;
    publishing = true;
    try {
      const at = Date.now();
      const connected = socket?.readyState === WebSocket.OPEN;
      const payload = {
        collectorId, at, connected,
        books: symbols.map(symbol => {
          const view = books.get(symbol)!.checkFreshness(at, FRESHNESS_BUDGET_MS);
          if (view.status === 'synchronized') {
            return {
              symbol, status: 'synchronized', lastUpdateId: view.lastUpdateId,
              lastReceivedAtMs: view.lastReceivedAtMs,
              bids: view.bids.slice(0, MAX_LEVELS_TO_PUBLISH),
              asks: view.asks.slice(0, MAX_LEVELS_TO_PUBLISH),
            };
          }
          return {
            symbol, status: 'recovery_required', lastUpdateId: null,
            lastReceivedAtMs: null, bids: [], asks: [],
          };
        }),
      };
      const rawBody = JSON.stringify(payload);
      const signature = createHmac('sha256', signingSecret).update(rawBody, 'utf8').digest('hex');
      const response = await fetch(ingestUrl, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-dro-learning-token': token, 'x-dro-signature': signature },
        body: rawBody, cache: 'no-store', signal: AbortSignal.timeout(8_000),
      });
      if (!response.ok) {
        log('heartbeat_rejected', { status: response.status, retryAfter: response.headers.get('retry-after') });
        return;
      }
      const result = await response.json() as { ok?: boolean; storage?: string; booksPersisted?: number };
      if (result.ok !== true || result.storage !== 'DATABASE' || result.booksPersisted !== symbols.length) {
        log('heartbeat_not_persisted', { storage: result.storage, booksPersisted: result.booksPersisted });
        return;
      }
      published++;
      log('heartbeat_persisted', {
        connected, books: payload.books.map(book => ({ symbol: book.symbol, status: book.status })),
        received, rejected, published,
      });
    } catch (error) {
      log('heartbeat_error', { message: error instanceof Error ? error.message : 'unknown' });
    } finally {
      publishing = false;
    }
  }

  const freshnessTimer = setInterval(() => {
    if (!socket || socket.readyState !== WebSocket.OPEN) return;
    for (const [symbol, book] of books) {
      const view = book.checkFreshness(Date.now(), FRESHNESS_BUDGET_MS);
      if (view.status === 'recovery_required') {
        forceReconnect(`${symbol}: ${view.reason || 'depth stream stale'}`);
        return;
      }
    }
  }, 1_000);
  const publishTimer = setInterval(() => { void publishHeartbeat(); }, PUBLISH_INTERVAL_MS);

  async function shutdown(signal: string) {
    if (stopped) return;
    stopped = true;
    clearInterval(freshnessTimer);
    clearInterval(publishTimer);
    if (reconnectTimer) clearTimeout(reconnectTimer);
    if (connectTimer) clearTimeout(connectTimer);
    if (stableTimer) clearTimeout(stableTimer);
    reconnectTimer = null;
    connectTimer = null;
    stableTimer = null;
    socket?.close(1000, 'Worker shutdown');
    log('worker_stopped', { signal, received, rejected, published });
  }
  process.once('SIGTERM', () => { void shutdown('SIGTERM'); });
  process.once('SIGINT', () => { void shutdown('SIGINT'); });

  connect();
  log('worker_started', { collectorId, symbols, ingestUrl: ingestUrl.toString(), publishIntervalMs: PUBLISH_INTERVAL_MS });
}

main().catch(error => {
  log('fatal_configuration_or_runtime_error', { message: error instanceof Error ? error.message : 'unknown' });
  process.exitCode = 1;
});
