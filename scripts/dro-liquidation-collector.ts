import { createHmac } from 'node:crypto';

const MAX_QUEUE = 20_000;
const MAX_BATCH = 500;
const FLUSH_MS = 2_000;
const POST_TIMEOUT_MS = 10_000;

type BinanceEnvelope = { stream?: string; data?: unknown };
type CollectorConfig = {
  symbols: string[];
  ingestUrl: string;
  learningToken: string;
  signingSecret: string;
};

export function parseCollectorConfig(env: NodeJS.ProcessEnv): CollectorConfig {
  const symbols = [...new Set((env.DRO_LIQUIDATION_SYMBOLS || 'BTCUSDT,ETHUSDT')
    .split(',').map(value => value.trim().toUpperCase()).filter(Boolean))];
  if (!symbols.length || symbols.length > 100 ||
      symbols.some(symbol => !/^[A-Z0-9]{2,20}$/.test(symbol))) {
    throw new Error('DRO_LIQUIDATION_SYMBOLS must contain 1–100 comma-separated Binance symbols.');
  }
  const ingestUrl = env.DRO_LIQUIDATION_INGEST_URL || 'https://market-intelligence-840b.onrender.com/api/historical-data/liquidations/ingest';
  const parsedUrl = new URL(ingestUrl);
  if (parsedUrl.protocol !== 'https:' && parsedUrl.hostname !== 'localhost') {
    throw new Error('DRO_LIQUIDATION_INGEST_URL must use HTTPS.');
  }
  const learningToken = env.DRO_LEARNING_TOKEN || '';
  const signingSecret = env.DRO_LIQUIDATION_INGEST_SECRET || '';
  if (learningToken.length < 24 || signingSecret.length < 32) {
    throw new Error('Collector requires DRO_LEARNING_TOKEN (24+ chars) and DRO_LIQUIDATION_INGEST_SECRET (32+ chars).');
  }
  return { symbols, ingestUrl: parsedUrl.toString(), learningToken, signingSecret };
}

export function signLiquidationBatch(rawBody: string, secret: string): string {
  return createHmac('sha256', secret).update(rawBody, 'utf8').digest('hex');
}

function log(event: string, details: Record<string, unknown> = {}) {
  // Never log tokens, signatures, raw payloads or full request headers.
  process.stdout.write(JSON.stringify({ component: 'dro-liquidation-collector', event, at: new Date().toISOString(), ...details }) + '\n');
}

async function main() {
  const config = parseCollectorConfig(process.env);
  if (typeof globalThis.WebSocket !== 'function') {
    throw new Error('This worker requires Node.js 20+ with the built-in WebSocket global enabled.');
  }

  let stopped = false;
  let socket: WebSocket | null = null;
  let reconnectTimer: NodeJS.Timeout | null = null;
  let reconnectAttempt = 0;
  let queue: unknown[] = [];
  let flushing = false;
  let lastEventAt = 0;
  let received = 0;
  let rejected = 0;
  const streams = config.symbols.map(symbol => `${symbol.toLowerCase()}@forceOrder`);
  const wsUrl = `wss://fstream.binance.com/stream?streams=${streams.join('/')}`;

  async function flush() {
    if (flushing || stopped || queue.length === 0) return;
    flushing = true;
    try {
      // Keep the batch in the queue until the server confirms durable acceptance.
      const batch = queue.slice(0, MAX_BATCH);
      const rawBody = JSON.stringify(batch);
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), POST_TIMEOUT_MS);
      try {
        const response = await fetch(config.ingestUrl, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'x-dro-learning-token': config.learningToken,
            'x-dro-signature': signLiquidationBatch(rawBody, config.signingSecret),
          },
          body: rawBody,
          signal: controller.signal,
          cache: 'no-store',
        });
        if (!response.ok) {
          const retryable = response.status === 408 || response.status === 429 || response.status >= 500;
          log('ingest_rejected', { status: response.status, retryable, queued: queue.length });
          if (!retryable) throw new Error(`Ingestion endpoint rejected batch with HTTP ${response.status}; stopping to avoid silent data loss.`);
          return;
        }
        const result = await response.json() as { ok?: boolean; receivedEvents?: number; storage?: string };
        if (result.ok !== true || result.receivedEvents !== batch.length || result.storage !== 'DATABASE') {
          throw new Error('Ingestion endpoint did not confirm the full batch was durably stored.');
        }
        queue = queue.slice(batch.length);
        log('batch_persisted', { count: batch.length, remaining: queue.length });
      } finally {
        clearTimeout(timeout);
      }
    } catch (error) {
      log('ingest_error', { message: error instanceof Error ? error.message : 'unknown', queued: queue.length });
      if (error instanceof Error && error.message.includes('stopping to avoid')) {
        stopped = true;
        socket?.close(1008, 'Ingestion configuration rejected');
      }
    } finally {
      flushing = false;
    }
  }

  function connect() {
    if (stopped) return;
    socket = new WebSocket(wsUrl);
    const current = socket;
    current.addEventListener('open', () => {
      reconnectAttempt = 0;
      log('stream_connected', { symbols: config.symbols.length });
    });
    current.addEventListener('message', event => {
      try {
        const parsed = JSON.parse(String(event.data)) as BinanceEnvelope;
        if (!parsed || typeof parsed !== 'object' || !parsed.data || typeof parsed.data !== 'object') {
          rejected++;
          return;
        }
        const data = parsed.data as Record<string, unknown>;
        if (data.e !== 'forceOrder' || !data.o || typeof data.o !== 'object') {
          rejected++;
          return;
        }
        const symbol = String((data.o as Record<string, unknown>).s || '').toUpperCase();
        if (!config.symbols.includes(symbol)) {
          rejected++;
          return;
        }
        if (queue.length >= MAX_QUEUE) {
          log('queue_capacity_reached', { queued: queue.length });
          current.close(1013, 'Collector queue full; backpressure');
          return;
        }
        queue.push(data);
        received++;
        const eventTime = Number(data.E);
        if (Number.isFinite(eventTime)) lastEventAt = Math.max(lastEventAt, eventTime);
      } catch {
        rejected++;
      }
    });
    current.addEventListener('error', () => log('stream_error'));
    current.addEventListener('close', event => {
      if (socket === current) socket = null;
      if (stopped) return;
      reconnectAttempt++;
      const base = Math.min(60_000, 1_000 * 2 ** Math.min(reconnectAttempt, 6));
      const delay = Math.round(base * (0.75 + Math.random() * 0.5));
      log('stream_disconnected', { code: event.code, reconnectInMs: delay, queued: queue.length });
      reconnectTimer = setTimeout(connect, delay);
    });
  }

  const flushTimer = setInterval(() => { void flush(); }, FLUSH_MS);
  const healthTimer = setInterval(() => {
    log('collector_heartbeat', {
      connected: socket?.readyState === WebSocket.OPEN,
      symbols: config.symbols.length,
      received,
      rejected,
      queued: queue.length,
      lastEventAt: lastEventAt || null,
    });
  }, 60_000);

  async function shutdown(signal: string) {
    if (stopped) return;
    stopped = true;
    log('shutdown_started', { signal, queued: queue.length });
    if (reconnectTimer) clearTimeout(reconnectTimer);
    clearInterval(flushTimer);
    clearInterval(healthTimer);
    socket?.close(1000, 'Worker shutdown');
    // Give the final durable batch a bounded chance to persist.
    const deadline = Date.now() + 15_000;
    while (queue.length && Date.now() < deadline) {
      stopped = false;
      await flush();
      stopped = true;
      if (queue.length) await new Promise(resolve => setTimeout(resolve, 500));
    }
    log('shutdown_finished', { remainingQueued: queue.length });
    process.exit(queue.length ? 1 : 0);
  }

  process.once('SIGTERM', () => { void shutdown('SIGTERM'); });
  process.once('SIGINT', () => { void shutdown('SIGINT'); });
  connect();
  log('collector_started', { symbols: config.symbols, ingestUrl: config.ingestUrl });
}

main().catch(error => {
  log('fatal_configuration_or_runtime_error', { message: error instanceof Error ? error.message : 'unknown' });
  process.exitCode = 1;
});
