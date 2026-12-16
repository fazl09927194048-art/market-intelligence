/** Bounded exponential reconnect delay with injectable randomness for deterministic tests. */
export function reconnectDelayMs(attempt: number, random = Math.random): number {
  if (!Number.isSafeInteger(attempt) || attempt < 1) throw new Error('Reconnect attempt must be a positive safe integer.');
  const exponent = Math.min(attempt - 1, 6);
  const base = Math.min(60_000, 1_000 * 2 ** exponent);
  const sample = random();
  const unit = Number.isFinite(sample) ? Math.min(1, Math.max(0, sample)) : 0.5;
  return Math.min(60_000, Math.max(250, Math.round(base * (0.75 + unit * 0.5))));
}

/** Reset only after a connection has remained open for the supplied stability window. */
export function shouldResetReconnectAttempts(openDurationMs: number, stabilityWindowMs = 30_000): boolean {
  return Number.isFinite(openDurationMs) && Number.isFinite(stabilityWindowMs) &&
    stabilityWindowMs >= 0 && openDurationMs >= stabilityWindowMs;
}
