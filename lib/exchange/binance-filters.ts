export type BinanceSymbolFilters = { filterType?: string; minQty?: string; maxQty?: string; stepSize?: string; minNotional?: string; notional?: string; applyToMarket?: boolean; applyMinToMarket?: boolean };
export type BinanceMarket = { symbol?: string; status?: string; filters?: BinanceSymbolFilters[] };

function decimalParts(value: unknown): { integer: bigint; scale: number } | null {
  const raw = String(value ?? '').trim();
  const match = /^(\d+)(?:\.(\d*))?(?:e([+-]?\d+))?$/i.exec(raw);
  if (!match) return null;
  const fraction = match[2] || '';
  const exponent = Number(match[3] || 0);
  if (!Number.isSafeInteger(exponent) || Math.abs(exponent) > 30) return null;
  let integer = BigInt(match[1] + fraction);
  let scale = fraction.length - exponent;
  if (scale < 0) { integer *= 10n ** BigInt(-scale); scale = 0; }
  return { integer, scale };
}
function compareDecimal(a: unknown, b: unknown): number | null {
  const x = decimalParts(a), y = decimalParts(b);
  if (!x || !y) return null;
  const scale = Math.max(x.scale, y.scale);
  const left = x.integer * 10n ** BigInt(scale - x.scale);
  const right = y.integer * 10n ** BigInt(scale - y.scale);
  return left < right ? -1 : left > right ? 1 : 0;
}
function isStepMultiple(quantity: unknown, step: unknown): boolean {
  const q = decimalParts(quantity), s = decimalParts(step);
  if (!q || !s || s.integer <= 0n) return false;
  const scale = Math.max(q.scale, s.scale);
  const qi = q.integer * 10n ** BigInt(scale - q.scale);
  const si = s.integer * 10n ** BigInt(scale - s.scale);
  return qi % si === 0n;
}

/** Fail closed rather than silently rounding a requested order quantity. */
export function validateBinanceOrderFilters(input: {
  market: BinanceMarket | undefined;
  quantity?: unknown;
  quoteQuantity?: unknown;
  price?: unknown;
  marketOrder: boolean;
}): void {
  const { market, quantity, quoteQuantity, price, marketOrder } = input;
  if (!market || !Array.isArray(market.filters)) throw new Error('BINANCE_FILTERS_UNAVAILABLE: exchange symbol filters could not be verified.');
  if (market.status && market.status !== 'TRADING') throw new Error('BINANCE_SYMBOL_NOT_TRADING: symbol is not currently tradable.');
  const filters = market.filters;
  if (quantity !== undefined && quantity !== null) {
    const qty = Number(quantity);
    if (!Number.isFinite(qty) || qty <= 0) throw new Error('BINANCE_INVALID_QUANTITY: quantity must be positive.');
    const preferred = marketOrder ? filters.find(f => f.filterType === 'MARKET_LOT_SIZE') : undefined;
    const lot = preferred && Number(preferred.stepSize) > 0 ? preferred : filters.find(f => f.filterType === 'LOT_SIZE');
    if (!lot) throw new Error('BINANCE_FILTERS_UNAVAILABLE: LOT_SIZE filter is missing.');
    if (compareDecimal(quantity, lot.minQty) === null || compareDecimal(quantity, lot.minQty)! < 0 ||
        compareDecimal(quantity, lot.maxQty) === null || compareDecimal(quantity, lot.maxQty)! > 0 ||
        !isStepMultiple(quantity, lot.stepSize)) {
      throw new Error('BINANCE_LOT_SIZE: quantity does not satisfy the exchange minQty, maxQty and stepSize.');
    }
  }
  if ((quantity === undefined || quantity === null) && (quoteQuantity === undefined || quoteQuantity === null)) return;
  const notionalFilter = filters.find(f => f.filterType === 'NOTIONAL') || filters.find(f => f.filterType === 'MIN_NOTIONAL');
  if (!notionalFilter) return;
  const minNotional = notionalFilter.minNotional ?? notionalFilter.notional;
  if (minNotional === undefined) throw new Error('BINANCE_FILTERS_UNAVAILABLE: minimum notional value is missing.');
  if (marketOrder && ((notionalFilter.filterType === 'MIN_NOTIONAL' && notionalFilter.applyToMarket === false) ||
      (notionalFilter.filterType === 'NOTIONAL' && notionalFilter.applyMinToMarket === false))) return;
  const notional = quoteQuantity !== undefined && quoteQuantity !== null
    ? Number(quoteQuantity)
    : Number(quantity) * Number(price);
  if (!Number.isFinite(notional) || notional <= 0) throw new Error('BINANCE_NOTIONAL_UNVERIFIED: a valid reference price is required to verify minimum notional.');
  if (compareDecimal(notional.toFixed(12), minNotional) === null || compareDecimal(notional.toFixed(12), minNotional)! < 0) {
    throw new Error('BINANCE_MIN_NOTIONAL: order notional is below the exchange minimum.');
  }
}
