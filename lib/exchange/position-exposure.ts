export function orderAddsExposure(input: { droGuard: boolean; accountType: string; side: string }): boolean {
  return input.droGuard || input.accountType.toUpperCase() === 'FUTURES' || input.side.toUpperCase() === 'BUY';
}

/** Fail closed for invalid exposure inputs; equality with the configured ceiling is allowed. */
export function isWithinPositionLimit(currentExposure: number, requestedNotional: number, maxPositionUsd: number): boolean {
  return [currentExposure, requestedNotional, maxPositionUsd].every(Number.isFinite)
    && currentExposure >= 0
    && requestedNotional > 0
    && maxPositionUsd > 0
    && currentExposure + requestedNotional <= maxPositionUsd;
}
