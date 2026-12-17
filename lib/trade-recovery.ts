export type RecoveryFinding = {
  code: 'EXCHANGE_POSITION_UNTRACKED' | 'LOCAL_POSITION_NOT_FOUND' | 'POSITION_UNPROTECTED' | 'PROTECTION_STATUS_UNKNOWN' | 'POSITION_QUANTITY_MISMATCH';
  severity: 'CRITICAL' | 'WARNING';
  symbol: string;
  side: 'LONG' | 'SHORT';
  quantity: number;
  message: string;
};

const n = (value: unknown) => {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
};

export function normalizeRecoveryPositions(response: any) {
  const rows = Array.isArray(response) ? response : Array.isArray(response?.positions) ? response.positions : null;
  if (!rows) throw new Error('Exchange position snapshot has an unknown shape; recovery cannot be marked complete.');
  return rows.flatMap((row: any) => {
    const symbol = String(row?.symbol || '').trim().toUpperCase();
    if (!symbol) throw new Error('Exchange position row is missing its symbol; recovery cannot be marked complete.');
    const rawSigned = row?.positionAmt ?? row?.positionAmount;
    const rawQuantity = row?.quantity;
    const hasSigned = rawSigned !== undefined && rawSigned !== null && rawSigned !== '';
    const hasQuantity = rawQuantity !== undefined && rawQuantity !== null && rawQuantity !== '';
    if (!hasSigned && !hasQuantity) throw new Error('Exchange position row is missing a verifiable quantity for ' + symbol + '.');
    const signed = hasSigned ? Number(rawSigned) : Number(rawQuantity);
    const explicitSide = String(row?.positionSide || '').toUpperCase();
    const quantityValue = hasQuantity ? Number(rawQuantity) : Math.abs(signed);
    if (!Number.isFinite(signed) || !Number.isFinite(quantityValue) || quantityValue < 0) {
      throw new Error('Exchange position quantity is malformed for ' + symbol + '; recovery is inconclusive.');
    }
    const quantity = Math.abs(quantityValue);
    const signedSide = signed > 0 ? 'LONG' : signed < 0 ? 'SHORT' : '';
    if (explicitSide === 'LONG' || explicitSide === 'SHORT') {
      if (signedSide && signedSide !== explicitSide) throw new Error('Exchange position side conflicts with its signed quantity for ' + symbol + '.');
    }
    const side = explicitSide === 'LONG' || explicitSide === 'SHORT' ? explicitSide : signedSide;
    if (quantity <= 1e-12 || (!side && quantity <= 1e-12)) return [];
    if (!side) throw new Error('Exchange position side is unknown for non-zero position ' + symbol + '.');
    return [{ symbol, side: side as 'LONG' | 'SHORT', quantity, raw: row }];
  });
}

export function buildRecoveryFindings(input: {
  remotePositions: any[];
  localTrades: any[];
  protection: { orders?: any[]; complete?: boolean; blockers?: string[] } | null;
}): RecoveryFinding[] {
  const findings: RecoveryFinding[] = [];
  const localOpen = input.localTrades.filter((trade: any) => {
    const state = String(trade.state || '').toUpperCase();
    const remaining = trade.remaining_quantity == null ? null : n(trade.remaining_quantity);
    const filled = n(trade.filled_quantity ?? trade.original_quantity);
    const closed = n(trade.closed_quantity);
    if (remaining !== null) return remaining > 1e-12;
    return !['CLOSED', 'REJECTED', 'CANCELED', 'CANCELLED', 'EXPIRED', 'FAILED', 'EMERGENCY_CLOSED'].includes(state) && filled - closed > 1e-12;
  });
  const key = (symbol: string, side: string) => symbol.toUpperCase() + ':' + side.toUpperCase();
  const remoteKeys = new Set(input.remotePositions.map(p => key(p.symbol, p.side)));
  const localKeys = new Set(localOpen.map(t => { const side = String(t.side).toUpperCase(); return key(String(t.symbol), side === 'BUY' || side === 'LONG' ? 'LONG' : 'SHORT'); }));

  for (const remote of input.remotePositions) {
    if (!localKeys.has(key(remote.symbol, remote.side))) {
      findings.push({
        code: 'EXCHANGE_POSITION_UNTRACKED', severity: 'CRITICAL',
        symbol: remote.symbol, side: remote.side, quantity: remote.quantity,
        message: 'A non-zero exchange position has no matching active DRO trade record. New entries must remain blocked until reviewed.'
      });
      continue;
    }
    if (input.protection?.complete !== true) {
      findings.push({
        code: 'PROTECTION_STATUS_UNKNOWN', severity: 'CRITICAL',
        symbol: remote.symbol, side: remote.side, quantity: remote.quantity,
        message: 'The exchange did not provide a complete, verified snapshot of native protective orders. Protection cannot be assumed.'
      });
      continue;
    }
    const matchingStops = (input.protection.orders || []).filter((order: any) => {
      const symbolMatches = String(order?.symbol || '').toUpperCase() === remote.symbol;
      const type = String(order?.type || order?.origType || '').toUpperCase();
      const stopKind = type === 'STOP' || type === 'STOP_MARKET' || type === 'STOP_LOSS' ||
        type === 'STOP_LOSS_LIMIT' || String(order?.stopOrderType || '').toUpperCase() === 'STOP_LOSS';
      const orderSide = String(order?.positionSide || '').toUpperCase();
      const sideMatches = !orderSide || orderSide === 'BOTH' || orderSide === remote.side;
      const orderDirection = String(order?.side || '').toUpperCase();
      const directionMatches = !orderDirection ||
        (remote.side === 'LONG' && orderDirection === 'SELL') ||
        (remote.side === 'SHORT' && orderDirection === 'BUY');
      const status = String(order?.status || '').toUpperCase();
      const active = !status || ['NEW', 'OPEN', 'WORKING', 'ACCEPTED', 'PARTIALLY_FILLED'].includes(status);
      const reduceOnly = order?.reduceOnly === true || String(order?.reduceOnly).toLowerCase() === 'true';
      const closePosition = order?.closePosition === true || String(order?.closePosition).toLowerCase() === 'true';
      const closing = reduceOnly || closePosition;
      const qty = n(order?.baseQuantity ?? order?.quantity ?? order?.origQty);
      const coversPosition = closePosition || qty + 1e-12 >= remote.quantity;
      return symbolMatches && stopKind && sideMatches && directionMatches && active && closing && coversPosition;
    });
    const protective = matchingStops.length > 0;
    if (!protective) {
      findings.push({
        code: 'POSITION_UNPROTECTED', severity: 'CRITICAL',
        symbol: remote.symbol, side: remote.side, quantity: remote.quantity,
        message: 'No matching native stop-loss order was found in a complete exchange snapshot. Manual review is required; DRO will not place a replacement automatically.'
      });
    }
  }

  for (const remote of input.remotePositions) {
    if (!localKeys.has(key(remote.symbol, remote.side))) continue;
    const localQuantity = localOpen.reduce((sum, trade) => {
      const rawSide = String(trade.side || '').toUpperCase();
      const side = rawSide === 'BUY' || rawSide === 'LONG' ? 'LONG' : 'SHORT';
      if (String(trade.symbol).toUpperCase() !== remote.symbol || side !== remote.side) return sum;
      const remaining = trade.remaining_quantity == null
        ? Math.max(0, n(trade.filled_quantity ?? trade.original_quantity) - n(trade.closed_quantity))
        : n(trade.remaining_quantity);
      return sum + remaining;
    }, 0);
    const tolerance = Math.max(1e-8, remote.quantity * 0.0001);
    if (Math.abs(localQuantity - remote.quantity) > tolerance) {
      findings.push({
        code: 'POSITION_QUANTITY_MISMATCH', severity: 'CRITICAL',
        symbol: remote.symbol, side: remote.side, quantity: remote.quantity,
        message: 'Exchange position quantity differs from the sum of active DRO trade quantities. Do not resume trading until fills and partial closes are reconciled.'
      });
    }
  }

  for (const trade of localOpen) {
    const rawSide = String(trade.side || '').toUpperCase();
    const side = rawSide === 'BUY' || rawSide === 'LONG' ? 'LONG' : 'SHORT';
    if (!remoteKeys.has(key(String(trade.symbol), side))) {
      findings.push({
        code: 'LOCAL_POSITION_NOT_FOUND', severity: 'WARNING',
        symbol: String(trade.symbol).toUpperCase(), side, quantity: n(trade.filled_quantity ?? trade.original_quantity),
        message: 'A locally active trade has no matching non-zero position in the exchange snapshot. Verify fills and closure history before changing its state.'
      });
    }
  }
  return findings;
}
