import type { ExchangeCredentials } from './types';

/** Exchange environment must be explicit; missing/unknown input must never fall back to LIVE. */
export function parseExchangeEnvironment(value: unknown): ExchangeCredentials['environment'] | null {
  if (typeof value !== 'string') return null;
  const normalized = value.trim().toUpperCase();
  return normalized === 'TESTNET' || normalized === 'LIVE' ? normalized : null;
}
