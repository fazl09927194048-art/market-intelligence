type Filter = Record<string, unknown>;
type Market = { filters?: unknown; contractMultiplier?: unknown; quantityUnit?: 'BASE_ASSET' | 'CONTRACTS'; minTradePrecision?: unknown };

const number = (value: unknown): number | null => {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
};
const aligned = (value: number, step: number) => {
  if (!(step > 0) || !(value >= 0)) return false;
  const quotient = value / step;
  return Math.abs(quotient - Math.round(quotient)) <= 1e-9 * Math.max(1, Math.abs(quotient));
};

export type FuturesOrderFilterInput = {
  market: Market | null | undefined;
  orderType: 'MARKET' | 'LIMIT';
  quantity: number;
  price?: number | null;
  referencePrice?: number | null;
};

export function validateFuturesOrderFilters(input: FuturesOrderFilterInput) {
  const blockers: string[] = [];
  const filters = Array.isArray(input.market?.filters)
    ? input.market!.filters as Filter[] : [];
  const get = (name: string) => filters.find(filter =>
    String(filter.filterType || '').toUpperCase() === name);
  const quantityUnit = input.market?.quantityUnit || 'CONTRACTS';
  const lot = get(input.orderType === 'MARKET' && quantityUnit !== 'BASE_ASSET' ? 'MARKET_LOT_SIZE' : 'LOT_SIZE');
  const priceFilter = get('PRICE_FILTER');
  const notionalFilter = get('NOTIONAL') || get('MIN_NOTIONAL');
  const quantity = input.quantity;
  const rawMultiplier = input.market?.contractMultiplier;
  const multiplier = rawMultiplier === undefined || rawMultiplier === null ? 1 : number(rawMultiplier);
  if (!Number.isFinite(quantity) || quantity <= 0) blockers.push('Quantity must be a positive finite number.');
  if (multiplier === null || multiplier <= 0) blockers.push('Contract multiplier is missing or invalid.');
  const exchangeQuantity = multiplier !== null && multiplier > 0 ? quantity / multiplier : NaN;
  const lotQuantity = quantityUnit === 'BASE_ASSET' ? quantity : exchangeQuantity;
  if (!lot) blockers.push('Required order-type quantity filter is missing.');
  if (lot) {
    const minQty = number(lot.minQty);
    const maxQty = number(lot.maxQty);
    const step = number(lot.stepSize);
    if (minQty === null || minQty <= 0 || maxQty === null || maxQty < minQty || step === null || step <= 0) {
      blockers.push('Quantity filter contains invalid bounds or step size.');
    } else {
      if (lotQuantity < minQty || lotQuantity > maxQty) blockers.push('Quantity is outside exchange min/max bounds in the filter quantity unit.');
      if (!aligned(lotQuantity, step)) blockers.push('Quantity is not aligned to the exchange step size in the filter quantity unit.');
    }
  }
  if (quantityUnit === 'BASE_ASSET') {
    const precisionStep = number(input.market?.minTradePrecision);
    if (precisionStep === null || precisionStep <= 0) {
      blockers.push('Contract quantity precision (minTradePrecision) is missing or invalid.');
    } else if (Number.isFinite(exchangeQuantity) && !aligned(exchangeQuantity, precisionStep)) {
      blockers.push('Contract quantity is not aligned to minTradePrecision.');
    }
  }

  let effectivePrice: number | null = null;
  if (input.orderType === 'LIMIT') {
    effectivePrice = input.price === undefined || input.price === null ? null : number(input.price);
    if (effectivePrice === null || effectivePrice <= 0) blockers.push('Limit price must be positive and finite.');
    if (!priceFilter) blockers.push('Price filter is missing.');
    if (priceFilter && effectivePrice !== null) {
      const minPrice = number(priceFilter.minPrice);
      const maxPrice = number(priceFilter.maxPrice);
      const tick = number(priceFilter.tickSize);
      if (minPrice === null || minPrice < 0 || maxPrice === null || maxPrice <= 0 || maxPrice < minPrice || tick === null || tick <= 0) blockers.push('Price filter contains invalid bounds or tick size.');
      else {
        if (effectivePrice < minPrice || effectivePrice > maxPrice) blockers.push('Price is outside exchange min/max bounds.');
        if (!aligned(effectivePrice, tick)) blockers.push('Price is not aligned to the exchange tick size.');
      }
    }
  } else {
    effectivePrice = input.referencePrice === undefined || input.referencePrice === null
      ? null : number(input.referencePrice);
    if (effectivePrice === null || effectivePrice <= 0) blockers.push('A valid reference price is required to verify market-order notional.');
  }

  if (!notionalFilter) blockers.push('Minimum notional filter is missing.');
  else if (effectivePrice !== null && effectivePrice > 0 && Number.isFinite(quantity) && quantity > 0 && multiplier !== null && multiplier > 0) {
    const minNotional = number(notionalFilter.notional ?? notionalFilter.minNotional);
    const maxNotional = number(notionalFilter.maxNotional);
    const notional = quantity * effectivePrice;
    if (minNotional === null || minNotional < 0) blockers.push('Minimum notional filter is invalid.');
    else if (minNotional > 0 && notional < minNotional) blockers.push('Order notional is below the exchange minimum.');
    if (maxNotional !== null && maxNotional > 0 && notional > maxNotional) blockers.push('Order notional exceeds the exchange maximum.');
  }

  return { valid: blockers.length === 0, blockers, notional: effectivePrice !== null && quantity > 0 ? quantity * effectivePrice : null };
}


export function validateFuturesTriggerPrice(market: Market | null | undefined, triggerPrice: number) {
  const blockers: string[] = [];
  const filters = Array.isArray(market?.filters) ? market!.filters as Filter[] : [];
  const priceFilter = filters.find(filter => String(filter.filterType || '').toUpperCase() === 'PRICE_FILTER');
  if (!Number.isFinite(triggerPrice) || triggerPrice <= 0) {
    blockers.push('Trigger price must be positive and finite.');
  }
  if (!priceFilter) {
    blockers.push('Price filter is missing for trigger order.');
  } else {
    const minPrice = number(priceFilter.minPrice);
    const maxPrice = number(priceFilter.maxPrice);
    const tick = number(priceFilter.tickSize);
    if (minPrice === null || minPrice < 0 || maxPrice === null || maxPrice <= 0 || maxPrice < minPrice || tick === null || tick <= 0) {
      blockers.push('Trigger price filter contains invalid bounds or tick size.');
    } else {
      if (triggerPrice < minPrice || triggerPrice > maxPrice) blockers.push('Trigger price is outside exchange min/max bounds.');
      if (!aligned(triggerPrice, tick)) blockers.push('Trigger price is not aligned to the exchange tick size.');
    }
  }
  return { valid: blockers.length === 0, blockers };
}
