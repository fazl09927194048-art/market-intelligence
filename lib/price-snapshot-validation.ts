export type NormalizedPriceRow = {
  symbol: string; price: number; change24h: number; volume24h: number;
  high24h: number; low24h: number; bid: number; ask: number; trades: number;
  exchangeTime: number; source: 'Binance';
};

export function isPriceCacheUsable(at: number, now: number, maxAgeMs = 10_000): boolean {
  const age = now - at;
  return Number.isFinite(at) && Number.isFinite(now) && Number.isFinite(maxAgeMs) &&
    at > 0 && maxAgeMs >= 0 && age >= 0 && age <= maxAgeMs;
}

function finite(value: unknown): number | null {
  const parsed = typeof value === 'number' ? value : typeof value === 'string' && value.trim() ? Number(value) : NaN;
  return Number.isFinite(parsed) ? parsed : null;
}

/** Reject partial or malformed ticker batches rather than caching incomplete market state. */
export function normalizeBinanceTickerRows(rows: unknown, requestedSymbols: string[], now = Date.now()): Record<string, NormalizedPriceRow> | null {
  if (!Array.isArray(rows) || requestedSymbols.length === 0) return null;
  const requested = new Set(requestedSymbols);
  const result: Record<string, NormalizedPriceRow> = {};
  for (const value of rows) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
    const row = value as Record<string, unknown>;
    if (typeof row.symbol !== 'string' || !requested.has(row.symbol) || result[row.symbol]) return null;
    const price = finite(row.lastPrice), change24h = finite(row.priceChangePercent);
    const volume24h = finite(row.quoteVolume), high24h = finite(row.highPrice), low24h = finite(row.lowPrice);
    const bid = finite(row.bidPrice), ask = finite(row.askPrice), trades = finite(row.count), exchangeTime = finite(row.closeTime);
    if (price === null || price <= 0 || change24h === null || volume24h === null || volume24h < 0 ||
        high24h === null || low24h === null || high24h <= 0 || low24h <= 0 || high24h < low24h ||
        bid === null || ask === null || bid <= 0 || ask < bid ||
        trades === null || !Number.isSafeInteger(trades) || trades < 0 ||
        exchangeTime === null || !Number.isSafeInteger(exchangeTime) || exchangeTime <= 0 || !Number.isFinite(now) || exchangeTime > now + 30_000 || now - exchangeTime > 120_000) return null;
    result[row.symbol] = { symbol: row.symbol, price, change24h, volume24h, high24h, low24h, bid, ask, trades, exchangeTime, source: 'Binance' };
  }
  return requestedSymbols.every(symbol => Boolean(result[symbol])) ? result : null;
}
