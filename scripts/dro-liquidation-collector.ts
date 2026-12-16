import { parseCollectorConfig, signLiquidationBatch, unwrapAllowedForceOrderEnvelope } from '../lib/dro-liquidation-collector-config';
import { JsonlLiquidationSpool } from '../lib/dro-liquidation-spool';

const MAX_QUEUE = 20_000;
const MAX_BATCH = 500;
const FLUSH_MS = 7_000;
const POST_TIMEOUT_MS = 10_000;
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
  const spoolFile = process.env.DRO_LIQUIDATION_SPOOL_FILE?.trim();
  const spool = spoolFile ? new JsonlLiquidationSpool(spoolFile, MAX_QUEUE) : null;
  let queue: unknown[] = spool ? spool.load() : [];
  if (queue.some(item => !unwrapAllowedForceOrderEnvelope(item, config.symbols))) {
    throw new Error('Persistent spool contains an invalid or disallowed Binance event; refusing to discard queued data.');
  }
  if (queue.length) log('spool_recovered', { queued: queue.length });
  if (!spool) log('durability_warning', { message: 'No persistent spool configured; queued events may be lost on process crash.' });
  let flushing = false;
  let retryNotBefore = 0;
  let retryCount = 0;
  let lastEventAt = 0;
  let received = 0;
  let rejected = 0;
  const receivedBySymbol: Record<string, number> = Object.fromEntries(config.symbols.map(symbol => [symbol, 0]));
  const lastEventBySymbol: Record<string, number | null> = Object.fromEntries(config.symbols.map(symbol => [symbol, null]));
  const streams = config.symbols.map(symbol => `${symbol.toLowerCase()}@forceOrder`);
  const healthUrl = new URL('/api/historical-data/liquidations/health', config.ingestUrl).toString();
  const collectorId = (process.env.DRO_LIQUIDATION_COLLECTOR_ID || 'render-liquidation-collector').trim();
  if (!/^[a-zA-Z0-9._-]{1,80}$/.test(collectorId)) throw new Error('DRO_LIQUIDATION_COLLECTOR_ID is invalid.');
  const wsUrl = `wss://fstream.binance.com/stream?streams=${streams.join('/')}`;

  async function flush(force = false) {
    if (flushing || (stopped && !force) || queue.length === 0 || (!force && Date.now() < retryNotBefore)) return;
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
          if (retryable) {
            retryCount++;
            const retryHeader = Number(response.headers.get('retry-after'));
            const delay = response.status === 429 && Number.isFinite(retryHeader) && retryHeader > 0
              ? Math.min(120_000, retryHeader * 1_000)
              : Math.min(60_000, 2_000 * 2 ** Math.min(retryCount, 5));
            retryNotBefore = Date.now() + delay;
          }
          if (!retryable) throw new Error(`Ingestion endpoint rejected batch with HTTP ${response.status}; stopping to avoid silent data loss.`);
          return;
        }
        const result = await response.json() as { ok?: boolean; receivedEvents?: number; storage?: string };
        if (result.ok !== true || result.receivedEvents !== batch.length || result.storage !== 'DATABASE') {
          throw new Error('Ingestion endpoint did not confirm the full batch was durably stored.');
        }
        // Remove the acknowledged prefix from durable disk before memory; retries remain idempotent if this fails.
        spool?.acknowledge(batch.length);
        queue = queue.slice(batch.length);
        retryCount = 0;
        retryNotBefore = 0;
        log('batch_persisted', { count: batch.length, remaining: queue.length });
      } finally {
        clearTimeout(timeout);
      }
    } catch (error) {
      retryCount++;
      retryNotBefore = Date.now() + Math.min(60_000, 2_000 * 2 ** Math.min(retryCount, 5));
      log('ingest_error', { message: error instanceof Error ? error.message : 'unknown', queued: queue.length });
      if (error instanceof Error && error.message.includes('stopping to avoid')) {
        stopped = true;
        clearInterval(flushTimer);
        clearInterval(healthTimer);
        if (reconnectTimer) clearTimeout(reconnectTimer);
        socket?.close(1008, 'Ingestion configuration rejected');
        process.exitCode = 1;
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
        const parsed: unknown = JSON.parse(String(event.data));
        const allowedEnvelope = unwrapAllowedForceOrderEnvelope(parsed, config.symbols);
        if (!allowedEnvelope) {
          rejected++;
          return;
        }
        const data = allowedEnvelope.data as Record<string, unknown>;
        const symbol = String((data.o as Record<string, unknown>).s).toUpperCase();
        if (queue.length >= MAX_QUEUE) {
          log('queue_capacity_reached', { queued: queue.length });
          current.close(1013, 'Collector queue full; backpressure');
          return;
        }
        // Persist locally before acknowledging receipt into the in-memory queue.
        try { spool?.append(allowedEnvelope); }
        catch (error) {
          // A failed append may have written a partial record. Stop this process rather
          // than reconnecting with memory/disk queues out of sync; restart recovery will
          // validate the spool and refuse malformed data instead of silently dropping it.
          stopped = true;
          clearInterval(flushTimer);
          clearInterval(healthTimer);
          if (reconnectTimer) clearTimeout(reconnectTimer);
          log('spool_write_failed_worker_stopping', { message: error instanceof Error ? error.message : 'unknown' });
          current.close(1013, 'Persistent spool unavailable; worker stopping');
          process.exitCode = 1;
          return;
        }
        // API validates the full { stream, data: { e, E, o } } envelope.
        queue.push(allowedEnvelope);
        received++;
        receivedBySymbol[symbol]++;
        const eventTime = Number(data.E);
        if (Number.isFinite(eventTime)) {
          lastEventAt = Math.max(lastEventAt, eventTime);
          lastEventBySymbol[symbol] = Math.max(lastEventBySymbol[symbol] || 0, eventTime);
        }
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

  async function publishHeartbeat() {
    const body = JSON.stringify({
      collectorId,
      at: Date.now(),
      connected: socket?.readyState === WebSocket.OPEN,
      queueDepth: queue.length,
      received,
      rejected,
      symbols: config.symbols.map(symbol => ({
        symbol,
        received: receivedBySymbol[symbol],
        lastEventAt: lastEventBySymbol[symbol],
      })),
    });
    try {
      const response = await fetch(healthUrl, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-dro-learning-token': config.learningToken,
          'x-dro-signature': signLiquidationBatch(body, config.signingSecret),
        },
        body,
        cache: 'no-store',
        signal: AbortSignal.timeout(8_000),
      });
      if (!response.ok) {
        log('heartbeat_rejected', { status: response.status });
        return;
      }
      const result = await response.json() as { ok?: boolean; storage?: string };
      if (result.ok !== true || result.storage !== 'DATABASE') {
        log('heartbeat_not_persisted');
        return;
      }
      log('heartbeat_persisted', { symbols: config.symbols.length, connected: socket?.readyState === WebSocket.OPEN });
    } catch (error) {
      log('heartbeat_error', { message: error instanceof Error ? error.message : 'unknown' });
    }
  }

  const flushTimer = setInterval(() => { void flush(); }, FLUSH_MS);
  void publishHeartbeat();
  const healthTimer = setInterval(() => {
    void publishHeartbeat();
    log('collector_heartbeat', {
      connected: socket?.readyState === WebSocket.OPEN,
      symbols: config.symbols.length,
      received,
      rejected,
      queued: queue.length,
      lastEventAt: lastEventAt || null,
      receivedBySymbol,
      lastEventBySymbol,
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
      await flush(true);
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
