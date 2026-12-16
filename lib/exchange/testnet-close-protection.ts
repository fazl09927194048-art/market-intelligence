export type TestnetProtectionOrder = Record<string, unknown>;

export type TestnetCloseProtectionAssessment = {
  ok: boolean;
  phase: 'BEFORE_CLOSE' | 'AFTER_CLOSE';
  positionAmount: number | null;
  stopVisible: boolean;
  takeProfitVisible: boolean;
  orphanProtectionCount: number;
  blockers: string[];
};

function clientId(row: TestnetProtectionOrder): string {
  return String(row.clientOrderId ?? row.origClientOrderId ?? row.newClientOrderId ?? '');
}

function isActiveProtection(
  row: TestnetProtectionOrder,
  clientOrderId: string,
  type: 'STOP_MARKET' | 'TAKE_PROFIT_MARKET',
  exitSide: 'BUY' | 'SELL',
  expectedPrice: number,
): boolean {
  const price = Number(row.stopPrice);
  return clientId(row) === clientOrderId &&
    String(row.type ?? '').toUpperCase() === type &&
    String(row.status ?? '').toUpperCase() === 'NEW' &&
    String(row.side ?? '').toUpperCase() === exitSide &&
    String(row.positionSide ?? '').toUpperCase() === 'BOTH' &&
    String(row.workingType ?? '').toUpperCase() === 'MARK_PRICE' &&
    (row.closePosition === true || String(row.closePosition).toLowerCase() === 'true') &&
    Number.isFinite(price) && price > 0 &&
    Math.abs(price - expectedPrice) <= Math.max(1e-8, Math.abs(expectedPrice) * 1e-8);
}

/**
 * Verifies that a Testnet partial/full close does not leave a remaining position
 * without both native protections, or leave stale closePosition orders after flatness.
 * It is deliberately read-only; callers decide whether the close is reconciled.
 */
export function assessTestnetCloseProtection(input: {
  phase: 'BEFORE_CLOSE' | 'AFTER_CLOSE';
  entrySide: string;
  positionAmount: number | null;
  openOrders: TestnetProtectionOrder[];
  openOrdersAvailable: boolean;
  clientOrderIds: { stop: string; takeProfit: string };
  expectedPrices: { stop: number; takeProfit: number };
}): TestnetCloseProtectionAssessment {
  const blockers: string[] = [];
  const positionAmount = input.positionAmount;
  const entrySide = String(input.entrySide).toUpperCase();
  const validEntrySide = entrySide === 'BUY' || entrySide === 'SELL';
  const validPosition = positionAmount !== null && Number.isFinite(positionAmount);
  if (!input.openOrdersAvailable) blockers.push('Exchange open-order snapshot is unavailable.');
  if (!validEntrySide) blockers.push('Original Testnet entry side could not be verified.');
  if (!validPosition) blockers.push('Exchange position amount is unavailable or invalid.');

  const rows = input.openOrdersAvailable ? input.openOrders : [];
  const stopRows = rows.filter(row => clientId(row) === input.clientOrderIds.stop);
  const targetRows = rows.filter(row => clientId(row) === input.clientOrderIds.takeProfit);
  const exitSide = entrySide === 'BUY' ? 'SELL' : 'BUY';
  const stopVisible = validEntrySide && Number.isFinite(input.expectedPrices.stop) &&
    input.expectedPrices.stop > 0 && stopRows.some(row => isActiveProtection(
      row, input.clientOrderIds.stop, 'STOP_MARKET', exitSide, input.expectedPrices.stop,
    ));
  const takeProfitVisible = validEntrySide && Number.isFinite(input.expectedPrices.takeProfit) &&
    input.expectedPrices.takeProfit > 0 && targetRows.some(row => isActiveProtection(
      row, input.clientOrderIds.takeProfit, 'TAKE_PROFIT_MARKET', exitSide, input.expectedPrices.takeProfit,
    ));

  if (validPosition && validEntrySide) {
    const isFlat = Math.abs(positionAmount as number) <= 1e-12;
    const directionMatches = isFlat || (entrySide === 'BUY' ? (positionAmount as number) > 0 : (positionAmount as number) < 0);
    if (!directionMatches) blockers.push('Exchange position direction no longer matches the certified entry.');
    if (input.phase === 'BEFORE_CLOSE' && isFlat) blockers.push('No open position remains to close.');
    if (input.phase === 'AFTER_CLOSE' && !isFlat && (!stopVisible || !takeProfitVisible)) {
      blockers.push('Remaining Testnet position does not retain both verified native protections.');
    }
    if (input.phase === 'BEFORE_CLOSE' && !isFlat && (!stopVisible || !takeProfitVisible)) {
      blockers.push('Position must have both verified native protections before a close is allowed.');
    }
    if (input.phase === 'AFTER_CLOSE' && isFlat && (stopRows.length > 0 || targetRows.length > 0)) {
      blockers.push('Flat position still has one or more certified closePosition protection orders open.');
    }
  }

  return {
    ok: blockers.length === 0,
    phase: input.phase,
    positionAmount,
    stopVisible,
    takeProfitVisible,
    orphanProtectionCount: input.phase === 'AFTER_CLOSE' && validPosition &&
      Math.abs(positionAmount as number) <= 1e-12 ? stopRows.length + targetRows.length : 0,
    blockers,
  };
}
