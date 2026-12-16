import { validateFuturesOrderFilters } from './order-filters';

export type FuturesPositionMode = 'ONE_WAY' | 'HEDGE';
export type FuturesPositionSide = 'BOTH' | 'LONG' | 'SHORT';

export type FuturesReduceOnlyClosePlan = {
  ok: boolean;
  order?: {
    symbol: string;
    side: 'BUY' | 'SELL';
    type: 'MARKET';
    quantity: number;
    /** Binance rejects reduceOnly in Hedge Mode; positionSide scopes the close instead. */
    reduceOnly?: true;
    positionSide: FuturesPositionSide;
  };
  blockers: string[];
};

/**
 * Creates a validated close-only plan from an exchange-reported position.
 * One-way mode uses the signed position amount and reduceOnly.
 * Hedge mode requires an explicit LONG/SHORT leg and omits reduceOnly,
 * because Binance USD-M rejects reduceOnly when dualSidePosition is enabled.
 */
export function buildFuturesReduceOnlyClosePlan(input: {
  symbol: string;
  positionAmount: number;
  requestedQuantity: number;
  referencePrice: number;
  market: { filters?: unknown } | null;
  positionMode?: FuturesPositionMode;
  positionSide?: FuturesPositionSide;
}): FuturesReduceOnlyClosePlan {
  const symbol = String(input.symbol || '').trim().toUpperCase();
  const position = Number(input.positionAmount);
  const quantity = Number(input.requestedQuantity);
  const referencePrice = Number(input.referencePrice);
  const mode = input.positionMode || 'ONE_WAY';
  const suppliedSide = input.positionSide || 'BOTH';
  const blockers: string[] = [];

  if (!/^[A-Z0-9]{2,20}$/.test(symbol)) blockers.push('Invalid Futures symbol.');
  if (mode !== 'ONE_WAY' && mode !== 'HEDGE') blockers.push('Position mode is not verified.');
  if (!Number.isFinite(position) || position === 0) blockers.push('No open Futures position exists to close.');
  if (!Number.isFinite(quantity) || quantity <= 0) blockers.push('Close quantity must be positive and finite.');
  if (Number.isFinite(position) && Number.isFinite(quantity) && quantity > Math.abs(position) + 1e-12) {
    blockers.push('Close quantity exceeds the exchange-reported open position.');
  }
  if (!Number.isFinite(referencePrice) || referencePrice <= 0) blockers.push('A positive exchange reference price is required.');

  let closeSide: 'BUY' | 'SELL' | undefined;
  let orderPositionSide: FuturesPositionSide | undefined;
  if (mode === 'ONE_WAY') {
    if (suppliedSide !== 'BOTH') blockers.push('One-way mode requires the BOTH position side.');
    else {
      closeSide = position > 0 ? 'SELL' : 'BUY';
      orderPositionSide = 'BOTH';
    }
  } else if (mode === 'HEDGE') {
    if (suppliedSide !== 'LONG' && suppliedSide !== 'SHORT') {
      blockers.push('Hedge mode requires an explicit LONG or SHORT position leg.');
    } else {
      closeSide = suppliedSide === 'LONG' ? 'SELL' : 'BUY';
      orderPositionSide = suppliedSide;
    }
  }

  if (blockers.length || !closeSide || !orderPositionSide) return { ok: false, blockers };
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
      side: closeSide,
      type: 'MARKET',
      quantity,
      ...(mode === 'ONE_WAY' ? { reduceOnly: true as const } : {}),
      positionSide: orderPositionSide,
    },
    blockers: [],
  };
}
