export type ReconciliationOrderLookup = {
  requestedClientOrderId: string;
  order: Record<string, unknown> | null;
  lookup: 'FOUND' | 'NOT_FOUND' | 'UNAVAILABLE';
};

export type ReconciliationAssessmentInput = {
  intent: string;
  clientOrderIds: { entry?: string; stop?: string; takeProfit?: string };
  expectedProtectionPrices?: { stop?: number; takeProfit?: number };
  observations: ReconciliationOrderLookup[];
  openOrders: Record<string, unknown>[];
  openOrdersAvailable: boolean;
  position: Record<string, unknown> | null;
  positionsAvailable: boolean;
};

function clientId(row: Record<string, unknown>): string {
  return String(row.clientOrderId ?? row.origClientOrderId ?? row.newClientOrderId ?? '');
}
function truthy(value: unknown): boolean {
  return value === true || String(value).toLowerCase() === 'true';
}

export function assessTestnetReconciliation(input: ReconciliationAssessmentInput) {
  const entry = input.observations[0]?.order ?? null;
  const entrySide = String(entry?.side ?? '').toUpperCase();
  const expectedExitSide = entrySide === 'BUY' ? 'SELL' : entrySide === 'SELL' ? 'BUY' : '';
  const isProtection = (row: Record<string, unknown>, id: string | undefined, type: string, expectedPrice: number | undefined) => {
    const actualPrice = Number(row.stopPrice);
    const validExpectedPrice = expectedPrice !== undefined && Number.isFinite(expectedPrice) && expectedPrice > 0;
    const priceMatches = validExpectedPrice && Number.isFinite(actualPrice) && actualPrice > 0 &&
      Math.abs(actualPrice - expectedPrice) <= Math.max(1e-8, expectedPrice * 1e-8);
    return Boolean(id) && clientId(row) === id &&
      String(row.type ?? '').toUpperCase() === type &&
      ['NEW', 'PARTIALLY_FILLED'].includes(String(row.status ?? '').toUpperCase()) &&
      String(row.side ?? '').toUpperCase() === expectedExitSide &&
      String(row.positionSide ?? 'BOTH').toUpperCase() === 'BOTH' &&
      String(row.workingType ?? '').toUpperCase() === 'MARK_PRICE' &&
      priceMatches && truthy(row.closePosition);
  };

  const protections = input.intent === 'TESTNET_ORDER_HARNESS'
    ? {
        stopVisible: input.openOrdersAvailable && input.openOrders.some(row => isProtection(row, input.clientOrderIds.stop, 'STOP_MARKET', input.expectedProtectionPrices?.stop)),
        takeProfitVisible: input.openOrdersAvailable && input.openOrders.some(row => isProtection(row, input.clientOrderIds.takeProfit, 'TAKE_PROFIT_MARKET', input.expectedProtectionPrices?.takeProfit)),
        expectedExitSide: expectedExitSide || null,
      }
    : null;

  const rawAmount = input.position?.positionAmt;
  const hasPositionAmount = rawAmount !== undefined && rawAmount !== null && String(rawAmount).trim() !== '';
  const positionAmount = hasPositionAmount ? Number(rawAmount) : Number.NaN;
  const positionAmountValid = hasPositionAmount && Number.isFinite(positionAmount);
  // Entry orders should point in the same direction as the open position.
  // A reduce-only partial-close order must point in the opposite direction.
  const isPartialClose = input.intent === 'TESTNET_PARTIAL_CLOSE';
  const positionDirectionMatches = !positionAmountValid || positionAmount === 0 || !entrySide
    ? null
    : isPartialClose
      ? entrySide === 'SELL' ? positionAmount > 0 : positionAmount < 0
      : entrySide === 'BUY' ? positionAmount > 0 : positionAmount < 0;
  // A successful positions API response is not enough: the requested symbol and
  // its positionAmt must both be present. Missing fields are not proof of flatness.
  const conclusive = input.observations.length > 0 &&
    input.observations.every(item => item.lookup === 'FOUND') &&
    input.openOrdersAvailable && input.positionsAvailable && input.position !== null && positionAmountValid;
  const livePosition = positionAmountValid && positionAmount !== 0;
  const protectionMissing = input.intent === 'TESTNET_ORDER_HARNESS' && livePosition &&
    protections !== null && (!protections.stopVisible || !protections.takeProfitVisible);
  const orphanedProtectionOrders = input.intent === 'TESTNET_ORDER_HARNESS' && positionAmountValid && !livePosition &&
    protections !== null && (protections.stopVisible || protections.takeProfitVisible);

  const executedQty = Number(entry?.executedQty ?? 0);
  const entryStatus = String(entry?.status ?? '').toUpperCase();
  const partialFill = Number.isFinite(executedQty) && executedQty > 0 &&
    (entryStatus === 'PARTIALLY_FILLED' || entryStatus === 'CANCELED' || entryStatus === 'EXPIRED');

  const state = !conclusive ? 'RECONCILIATION_REQUIRED'
    : positionDirectionMatches === false ? 'POSITION_SIDE_MISMATCH'
    : protectionMissing ? 'UNPROTECTED_POSITION'
    : orphanedProtectionOrders ? 'ORPHANED_PROTECTION_ORDERS'
    : partialFill ? 'PARTIAL_FILL_REVIEW_REQUIRED'
    : 'OBSERVATIONS_COMPLETE_REVIEW_REQUIRED';

  return {
    state,
    conclusive,
    protections,
    position: {
      amount: !hasPositionAmount ? null : String(rawAmount),
      entryPrice: input.position?.entryPrice === undefined ? null : String(input.position.entryPrice),
      leverage: input.position?.leverage === undefined ? null : String(input.position.leverage),
      directionMatchesEntry: positionDirectionMatches,
    },
    entryFill: {
      status: entryStatus || null,
      executedQty: entry?.executedQty === undefined ? null : String(entry.executedQty),
      averagePrice: entry?.avgPrice === undefined ? null : String(entry.avgPrice),
      partialFill,
    },
  };
}
