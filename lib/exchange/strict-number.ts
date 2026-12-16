/**
 * Parse exchange numeric fields without coercing null or blank strings to zero.
 * A missing position amount must remain unknown, never imply a flat position.
 */
export function parseExchangeNumber(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  if (typeof value !== 'number' && typeof value !== 'string') return null;
  if (typeof value === 'string' && value.trim() === '') return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}
