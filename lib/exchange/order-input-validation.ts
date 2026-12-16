export function validateOrderQuantityInput(quantity: number | undefined, quoteQuantity: number | undefined, accountType?: string): void {
  const hasBase = quantity !== undefined && quantity !== null;
  const hasQuote = quoteQuantity !== undefined && quoteQuantity !== null;
  if (hasBase === hasQuote) {
    throw new Error(hasBase
      ? 'Provide either quantity or quoteOrderQty, not both.'
      : 'A positive quantity or quoteOrderQty is required.');
  }
  if (hasBase && (!Number.isFinite(quantity) || Number(quantity) <= 0)) throw new Error('quantity must be positive.');
  if (hasQuote && (!Number.isFinite(quoteQuantity) || Number(quoteQuantity) <= 0)) throw new Error('quoteOrderQty must be positive.');
  if (hasQuote && String(accountType || '').toUpperCase() === 'FUTURES') {
    throw new Error('quoteOrderQty is Spot-only; Futures requires an explicit base quantity.');
  }
}
