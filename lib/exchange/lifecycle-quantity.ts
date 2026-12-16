export function resolveRequestedBaseQuantity(orderQuantity: unknown, tradeOriginalQuantity: unknown): number {
  const order = Number(orderQuantity);
  if (Number.isFinite(order) && order > 0) return order;
  const trade = Number(tradeOriginalQuantity);
  if (Number.isFinite(trade) && trade > 0) return trade;
  return 0;
}
