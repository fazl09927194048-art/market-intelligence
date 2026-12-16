export type BinanceFillAccounting = {
  complete: boolean;
  fillCount: number;
  executedQuantity: number;
  quoteQuantity: number;
  averagePrice: number | null;
  realizedPnl: number;
  commissionsByAsset: Record<string, number>;
  blockers: string[];
};

/**
 * Aggregates Binance execution fills without mixing commission assets.
 * A full 1000-row page is treated as potentially truncated and therefore incomplete.
 */
export function aggregateBinanceFills(rows: unknown, pageLimit = 1000): BinanceFillAccounting {
  const blockers: string[] = [];
  let paginationComplete = true;
  if (rows && typeof rows === 'object' && !Array.isArray(rows) && Array.isArray((rows as Record<string, unknown>).rows)) {
    const envelope = rows as { rows: unknown[]; complete?: unknown; blockers?: unknown };
    rows = envelope.rows;
    paginationComplete = envelope.complete === true;
    if (Array.isArray(envelope.blockers)) {
      blockers.push(...envelope.blockers.filter((item): item is string => typeof item === 'string'));
    }
    if (!paginationComplete && blockers.length === 0) blockers.push('Execution fill pagination is not confirmed complete.');
    // The pagination helper has already established whether every page was read.
    pageLimit = Math.max(pageLimit, envelope.rows.length + 1);
  }
  if (!Array.isArray(rows)) {
    return { complete: false, fillCount: 0, executedQuantity: 0, quoteQuantity: 0, averagePrice: null, realizedPnl: 0, commissionsByAsset: {}, blockers: ['Exchange fills response is not an array.'] };
  }
  if (!Number.isSafeInteger(pageLimit) || pageLimit < 1) {
    return { complete: false, fillCount: 0, executedQuantity: 0, quoteQuantity: 0, averagePrice: null, realizedPnl: 0, commissionsByAsset: {}, blockers: ['Invalid fill page limit.'] };
  }

  let executedQuantity = 0;
  let quoteQuantity = 0;
  let realizedPnl = 0;
  const commissionsByAsset: Record<string, number> = {};
  const seen = new Set<string>();
  let validFillCount = 0;

  for (const [index, raw] of rows.entries()) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      blockers.push(`Fill ${index} is malformed.`);
      continue;
    }
    const row = raw as Record<string, unknown>;
    const id = String(row.id ?? row.tradeId ?? '');
    const qty = Number(row.qty);
    const price = Number(row.price);
    const quote = row.quoteQty === undefined ? qty * price : Number(row.quoteQty);
    const commission = Number(row.commission);
    const asset = String(row.commissionAsset ?? '').trim().toUpperCase();
    const pnl = row.realizedPnl === undefined ? 0 : Number(row.realizedPnl);

    if (!id || seen.has(id)) { blockers.push(`Fill ${index} has a missing or duplicate trade id.`); continue; }
    seen.add(id);
    if (![qty, price, quote, commission, pnl].every(Number.isFinite) || qty <= 0 || price <= 0 || quote <= 0 || commission < 0 || !asset) {
      blockers.push(`Fill ${id} contains invalid quantity, price, commission or asset data.`);
      continue;
    }
    executedQuantity += qty;
    quoteQuantity += quote;
    realizedPnl += pnl;
    commissionsByAsset[asset] = (commissionsByAsset[asset] || 0) + commission;
    validFillCount++;
  }

  if (rows.length === 0) blockers.push('No execution fills were returned.');
  if (rows.length >= pageLimit && paginationComplete) blockers.push('Fill page reached its limit; pagination is required before fees can be marked complete.');
  const valid = blockers.length === 0 && executedQuantity > 0 && quoteQuantity > 0;
  return {
    complete: valid,
    fillCount: validFillCount,
    executedQuantity,
    quoteQuantity,
    averagePrice: executedQuantity > 0 ? quoteQuantity / executedQuantity : null,
    realizedPnl,
    commissionsByAsset,
    blockers,
  };
}

/** Confirms complete fill totals and weighted price against the exchange order status. */
export function matchesBinanceOrderExecution(
  accounting: BinanceFillAccounting,
  expectedExecutedQuantity: number | null,
  expectedAveragePrice: number | null,
): boolean {
  if (!accounting.complete || expectedExecutedQuantity === null ||
      !Number.isFinite(expectedExecutedQuantity) || expectedExecutedQuantity <= 0 ||
      expectedAveragePrice === null || !Number.isFinite(expectedAveragePrice) || expectedAveragePrice <= 0 ||
      accounting.averagePrice === null) return false;
  const quantityTolerance = Math.max(1e-10, expectedExecutedQuantity * 1e-8);
  const priceTolerance = Math.max(1e-8, expectedAveragePrice * 1e-8);
  return Math.abs(accounting.executedQuantity - expectedExecutedQuantity) <= quantityTolerance &&
    Math.abs(accounting.averagePrice - expectedAveragePrice) <= priceTolerance;
}


export type ExecutionFillTotals = {
  complete: boolean;
  fillCount: number;
  executedQuantity: number;
  quoteQuantity: number;
  averagePrice: number | null;
  blockers: string[];
};

/** Exchange-neutral quantity/weighted-price aggregation for normalized Binance and Toobit fills. */
export function aggregateExecutionFills(input: unknown): ExecutionFillTotals {
  const blockers: string[] = [];
  let rows: unknown = input;
  let paginationComplete = false;
  if (input && typeof input === 'object' && !Array.isArray(input)) {
    const envelope = input as { rows?: unknown; complete?: unknown; blockers?: unknown };
    rows = envelope.rows;
    paginationComplete = envelope.complete === true;
    if (Array.isArray(envelope.blockers)) {
      blockers.push(...envelope.blockers.filter((item): item is string => typeof item === 'string'));
    }
    if (!paginationComplete && blockers.length === 0) blockers.push('Fill pagination is not confirmed complete.');
  } else if (Array.isArray(input)) {
    rows = input;
    paginationComplete = input.length < 1000;
    if (!paginationComplete) blockers.push('Fill response reached the page limit.');
  }
  if (!Array.isArray(rows)) {
    return { complete: false, fillCount: 0, executedQuantity: 0, quoteQuantity: 0, averagePrice: null, blockers: [...blockers, 'Execution fills response is not an array.'] };
  }
  const seen = new Set<string>();
  let executedQuantity = 0;
  let quoteQuantity = 0;
  let fillCount = 0;
  for (const [index, raw] of rows.entries()) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      blockers.push(`Fill ${index} is malformed.`);
      continue;
    }
    const row = raw as Record<string, unknown>;
    const id = String(row.id ?? row.tradeId ?? '').trim();
    const qty = Number(row.qty);
    const price = Number(row.price);
    const quote = row.quoteQty === undefined ? qty * price : Number(row.quoteQty);
    if (!id || seen.has(id)) {
      blockers.push(`Fill ${index} has a missing or duplicate trade id.`);
      continue;
    }
    seen.add(id);
    if (![qty, price, quote].every(Number.isFinite) || qty <= 0 || price <= 0 || quote <= 0) {
      blockers.push(`Fill ${id} has invalid quantity or price data.`);
      continue;
    }
    executedQuantity += qty;
    quoteQuantity += quote;
    fillCount++;
  }
  if (rows.length === 0) blockers.push('No execution fills were returned.');
  const valid = paginationComplete && blockers.length === 0 && fillCount > 0 && executedQuantity > 0 && quoteQuantity > 0;
  return { complete: valid, fillCount, executedQuantity, quoteQuantity,
    averagePrice: executedQuantity > 0 ? quoteQuantity / executedQuantity : null, blockers };
}

/** Strictly matches normalized execution fills to cumulative remote order status. */
export function matchesExecutionFillTotals(
  fills: ExecutionFillTotals,
  expectedExecutedQuantity: number,
  expectedAveragePrice: number | null,
): boolean {
  if (!fills.complete || !Number.isFinite(expectedExecutedQuantity) || expectedExecutedQuantity <= 0 ||
      expectedAveragePrice === null || !Number.isFinite(expectedAveragePrice) || expectedAveragePrice <= 0 ||
      fills.averagePrice === null) return false;
  const quantityTolerance = Math.max(1e-10, expectedExecutedQuantity * 1e-8);
  const priceTolerance = Math.max(1e-8, expectedAveragePrice * 1e-8);
  return Math.abs(fills.executedQuantity - expectedExecutedQuantity) <= quantityTolerance &&
    Math.abs(fills.averagePrice - expectedAveragePrice) <= priceTolerance;
}


/**
 * Resolve an exchange-reported average execution price. A limit/order price is
 * deliberately not accepted as a substitute for an average fill price.
 */
export function resolveReportedAverageFillPrice(remote: unknown, executedQuantity: number): number | null {
  if (!remote || typeof remote !== 'object' || !Number.isFinite(executedQuantity) || executedQuantity <= 0) return null;
  const row = remote as Record<string, unknown>;
  const direct = Number(row.avgPrice ?? row.averageFillPrice);
  if (Number.isFinite(direct) && direct > 0) return direct;
  for (const key of ['cummulativeQuoteQty', 'cumQuote', 'cumQuoteQty']) {
    if (row[key] === undefined || row[key] === null) continue;
    const quote = Number(row[key]);
    if (Number.isFinite(quote) && quote > 0) return quote / executedQuantity;
  }
  return null;
}
