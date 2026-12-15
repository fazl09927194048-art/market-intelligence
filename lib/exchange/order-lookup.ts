/** Classifies a failed Binance order lookup without authorizing any retry. */
export function classifyBinanceOrderLookupError(error: unknown): 'NOT_FOUND' | 'UNAVAILABLE' {
  // Binance -2013 means the queried order does not exist. Every other error
  // (timeouts, auth, rate limits, 5xx, malformed responses) stays ambiguous.
  const message = error instanceof Error ? error.message : String(error ?? '');
  return /BINANCE_-2013\\b/i.test(message) ? 'NOT_FOUND' : 'UNAVAILABLE';
}
