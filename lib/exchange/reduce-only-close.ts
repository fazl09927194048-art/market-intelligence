import { validateFuturesOrderFilters } from './order-filters';

export type FuturesReduceOnlyClosePlan = {
  ok: boolean;
  order?: { symbol: string; side: 'BUY' | 'SELL'; type: 'MARKET'; quantity: number; reduceOnly: true; positionSide: 'BOTH' };
  blockers: string[];
};

/** Creates a validated close-only plan from the exchange-reported signed position size. */
export function buildFuturesReduceOnlyClosePlan(input: {
  symbol: string;
  positionAmount: number;
  requestedQuantity: number;
  referencePrice: number;
  market: { filters?: unknown } | null;
}): FuturesReduceOnlyClosePlan {
  const symbol = String(input.symbol || '').trim().toUpperCase();
  const position = Number(input.positionAmount);
  const quantity = Number(input.requestedQuantity);
  const referencePrice = Number(input.referencePrice);
  const blockers: string[] = [];

  if (!/^[A-Z0-9]{2,20}$/.test(symbol)) blockers.push('Invalid Futures symbol.');
  if (!Number.isFinite(position) || position === 0) blockers.push('No open Futures position exists to close.');
  if (!Number.isFinite(quantity) || quantity <= 0) blockers.push('Close quantity must be positive and finite.');
  if (Number.isFinite(position) && Number.isFinite(quantity) && quantity > Math.abs(position) + 1e-12) {
    blockers.push('Close quantity exceeds the exchange-reported open position.');
  }
  if (!Number.isFinite(referencePrice) || referencePrice <= 0) blockers.push('A positive exchange reference price is required.');

  if (blockers.length) return { ok: false, blockers };
  const filterCheck = validateFuturesOrderFilters({
    market: input.market,
    orderType: 'MARKET',
    quantity,
    referencePrice,
  });
  if (!filterCheck.valid) return { ok: false, blockers: filterCheck.blockers };

  return {
    ok: true,
    order: {
      symbol,
      side: position > 0 ? 'SELL' : 'BUY',
      type: 'MARKET',
      quantity,
      reduceOnly: true,
      positionSide: 'BOTH',
    },
    blockers: [],
  };
}
