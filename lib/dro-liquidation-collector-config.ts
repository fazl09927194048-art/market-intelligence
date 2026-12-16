import { createHmac } from 'node:crypto';

export type CollectorConfig = {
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

/** Returns the original signed API envelope, not only Binance's nested data object. */
export function unwrapAllowedForceOrderEnvelope(raw: unknown, allowedSymbols: string[]): Record<string, unknown> | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const envelope = raw as Record<string, unknown>;
  if (!envelope.data || typeof envelope.data !== 'object' || Array.isArray(envelope.data)) return null;
  const data = envelope.data as Record<string, unknown>;
  if (data.e !== 'forceOrder' || !data.o || typeof data.o !== 'object' || Array.isArray(data.o)) return null;
  const order = data.o as Record<string, unknown>;
  const symbol = typeof order.s === 'string' ? order.s.toUpperCase() : '';
  return allowedSymbols.includes(symbol) ? envelope : null;
}
