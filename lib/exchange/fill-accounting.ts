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
  if (rows.length >= pageLimit) blockers.push('Fill page reached its limit; pagination is required before fees can be marked complete.');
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
