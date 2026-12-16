const ALLOWED_INTERVALS = new Set(['1m','3m','5m','15m','30m','1h','2h','4h','6h','8h','12h','1d','3d','1w','1M']);

export type MarketQueryInput = {
  symbol?: string | null;
  interval?: string | null;
  limit?: string | null;
};

export type MarketQueryResult =
  | { ok: true; value: { symbol: string; interval: string; limit: number } }
  | { ok: false; error: string };

export function normalizeMarketQuery(input: MarketQueryInput): MarketQueryResult {
  const symbol = (input.symbol ?? 'BTCUSDT').trim().toUpperCase();
  if (!/^[A-Z0-9]{2,20}$/.test(symbol)) {
    return { ok: false, error: 'Invalid market symbol.' };
  }

  const interval = input.interval ?? '15m';
  if (!ALLOWED_INTERVALS.has(interval)) {
    return { ok: false, error: 'Unsupported Futures candle interval.' };
  }

  const rawLimit = input.limit ?? '200';
  if (!/^\\d{1,3}$/.test(rawLimit)) {
    return { ok: false, error: 'Invalid candle limit.' };
  }
  const limit = Number(rawLimit);
  if (!Number.isSafeInteger(limit) || limit < 50 || limit > 500) {
    return { ok: false, error: 'Candle limit must be between 50 and 500.' };
  }

  return { ok: true, value: { symbol, interval, limit } };
}
