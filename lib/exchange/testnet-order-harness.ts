import { createHash } from 'node:crypto';
import { validateFuturesOrderFilters, validateFuturesTriggerPrice } from './order-filters';
import { aggregateBinanceFills, type BinanceFillAccounting } from './fill-accounting';

type JsonRecord = Record<string, unknown>;
type EntryStatus = 'NEW' | 'PARTIALLY_FILLED' | 'FILLED' | 'CANCELED' | 'REJECTED' | 'EXPIRED';

export type TestnetHarnessState =
  | 'RESERVED'
  | 'ENTRY_SUBMITTED'
  | 'ENTRY_CANCELED_REMAINDER'
  | 'ENTRY_NO_FILL'
  | 'PROTECTION_SUBMITTED'
  | 'PROTECTED'
  | 'UNPROTECTED_POSITION'
  | 'RECONCILIATION_REQUIRED'
  | 'DUPLICATE_REQUEST';

export type TestnetHarnessEvent = {
  state: TestnetHarnessState;
  symbol: string;
  clientOrderIds: { entry: string; stop: string; takeProfit: string };
  exchangeOrderIds?: { entry?: string; stop?: string; takeProfit?: string };
  executedQuantity?: number;
  averagePrice?: number;
  reason?: string;
  fillAccounting?: BinanceFillAccounting;
};

export type TestnetHarnessAdapter = {
  createOrder(params: JsonRecord): Promise<unknown>;
  getOrderStatus(symbol: string, orderId?: string, clientOrderId?: string): Promise<unknown>;
  getOpenOrders(symbol: string): Promise<unknown>;
  cancelOrder(symbol: string, orderId?: string, clientOrderId?: string): Promise<unknown>;
  getFills?(symbol: string, orderId: string): Promise<unknown>;
};

export type TestnetHarnessInput = {
  environment: string;
  accountType: string;
  preflightReady: boolean;
  positionMode: 'ONE_WAY' | 'HEDGE';
  idempotencyKey: string;
  symbol: string;
  side: 'BUY' | 'SELL';
  entryType: 'MARKET' | 'LIMIT';
  quantity: number;
  entryPrice?: number;
  referencePrice?: number;
  stopPrice: number;
  takeProfitPrice: number;
  market: { filters?: unknown } | null;
};

function record(value: unknown): JsonRecord {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as JsonRecord : {};
}
function positive(value: unknown): number | null {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : null;
}
function statusOf(value: unknown): EntryStatus | null {
  const status = String(record(value).status || '').toUpperCase();
  return ['NEW', 'PARTIALLY_FILLED', 'FILLED', 'CANCELED', 'REJECTED', 'EXPIRED'].includes(status)
    ? status as EntryStatus : null;
}
function clientIds(key: string) {
  const digest = createHash('sha256').update(key).digest('hex').slice(0, 20).toUpperCase();
  return { entry: `DROTN_E_${digest}`, stop: `DROTN_S_${digest}`, takeProfit: `DROTN_T_${digest}` };
}
function isOpenProtection(
  value: unknown, clientOrderId: string, type: string, expectedExitSide: string, expectedTriggerPrice: number,
): boolean {
  const row = record(value);
  const id = String(row.clientOrderId ?? row.origClientOrderId ?? row.newClientOrderId ?? '');
  const triggerPrice = positive(row.stopPrice);
  const priceTolerance = Math.max(1e-8, expectedTriggerPrice * 1e-8);
  return id === clientOrderId &&
    String(row.type || '').toUpperCase() === type &&
    String(row.side || '').toUpperCase() === expectedExitSide &&
    String(row.positionSide || '').toUpperCase() === 'BOTH' &&
    String(row.workingType || '').toUpperCase() === 'MARK_PRICE' &&
    triggerPrice !== null && Math.abs(triggerPrice - expectedTriggerPrice) <= priceTolerance &&
    ['NEW', 'PARTIALLY_FILLED'].includes(String(row.status || '').toUpperCase()) &&
    (row.closePosition === true || String(row.closePosition).toLowerCase() === 'true');
}

/**
 * Testnet-only USD-M Futures certification harness.
 * Idempotency reservation and persistence are injected so callers must provide
 * an atomic durable store before using this orchestration in an API route.
 * This module never accepts LIVE credentials or Spot accounts.
 */
export async function runTestnetOrderHarness(input: TestnetHarnessInput, deps: {
  adapter: TestnetHarnessAdapter;
  reserveIdempotency: (key: string, ids: ReturnType<typeof clientIds>) => Promise<boolean>;
  persist: (event: TestnetHarnessEvent) => Promise<void>;
}): Promise<TestnetHarnessEvent> {
  const symbol = String(input.symbol || '').trim().toUpperCase();
  if (String(input.environment).toUpperCase() !== 'TESTNET') throw new Error('Testnet harness rejects every non-TESTNET environment.');
  if (String(input.accountType).toUpperCase() !== 'FUTURES') throw new Error('Testnet harness supports USD-M Futures only.');
  if (!input.preflightReady) throw new Error('Testnet read-only preflight must pass before an order can be submitted.');
  if (input.positionMode !== 'ONE_WAY') throw new Error('Hedge mode is not certified; only ONE_WAY position mode is supported.');
  if (!/^[A-Za-z0-9._:-]{8,128}$/.test(input.idempotencyKey)) throw new Error('A valid idempotency key is required.');
  if (!/^[A-Z0-9]{2,20}$/.test(symbol)) throw new Error('Invalid Futures symbol.');
  if (!['BUY', 'SELL'].includes(input.side)) throw new Error('Invalid entry side.');

  const ids = clientIds(input.idempotencyKey);
  const referencePrice = input.entryType === 'LIMIT' ? input.entryPrice : input.referencePrice;
  const filterCheck = validateFuturesOrderFilters({
    market: input.market,
    orderType: input.entryType,
    quantity: input.quantity,
    price: input.entryPrice,
    referencePrice,
  });
  if (!filterCheck.valid) throw new Error(`Exchange order filters rejected the entry: ${filterCheck.blockers.join(' ')}`);

  const basis = positive(referencePrice);
  const stop = positive(input.stopPrice);
  const target = positive(input.takeProfitPrice);
  if (!basis || !stop || !target) throw new Error('Entry reference, stop and target must be positive finite prices.');
  const long = input.side === 'BUY';
  if (long ? !(stop < basis && target > basis) : !(stop > basis && target < basis)) {
    throw new Error('Stop and target must be on the correct sides of the entry reference price.');
  }
  const stopFilter = validateFuturesTriggerPrice(input.market, stop);
  const targetFilter = validateFuturesTriggerPrice(input.market, target);
  if (!stopFilter.valid || !targetFilter.valid) {
    throw new Error([...stopFilter.blockers, ...targetFilter.blockers].join(' '));
  }

  const reserved = await deps.reserveIdempotency(input.idempotencyKey, ids);
  if (!reserved) {
    return { state: 'DUPLICATE_REQUEST', symbol, clientOrderIds: ids, reason: 'Idempotency key was already reserved; no new order was submitted.' };
  }

  const emit = async (event: TestnetHarnessEvent) => { await deps.persist(event); return event; };
  await emit({ state: 'RESERVED', symbol, clientOrderIds: ids });

  const entryParams: JsonRecord = {
    symbol, side: input.side, type: input.entryType, quantity: input.quantity,
    clientOrderId: ids.entry, newOrderRespType: 'RESULT',
  };
  if (input.entryType === 'LIMIT') {
    entryParams.price = input.entryPrice;
    entryParams.timeInForce = 'GTC';
  }

  let entryAck: unknown;
  try {
    entryAck = await deps.adapter.createOrder(entryParams);
  } catch {
    // A timeout can happen after the exchange accepted the request. Never retry
    // blindly: reconcile by the deterministic client order id first.
    try {
      const recovered = await deps.adapter.getOrderStatus(symbol, undefined, ids.entry);
      const recoveredStatus = statusOf(recovered);
      if (!recoveredStatus) throw new Error('Ambiguous entry submission.');
      entryAck = recovered;
    } catch {
      return emit({ state: 'RECONCILIATION_REQUIRED', symbol, clientOrderIds: ids, reason: 'Entry submission outcome is ambiguous; reconcile by client order id before any retry.' });
    }
  }

  let entry = record(entryAck);
  let entryOrderId = entry.orderId === undefined ? undefined : String(entry.orderId);
  let entryStatus = statusOf(entryAck);
  if (!entryStatus) {
    try {
      const checked = await deps.adapter.getOrderStatus(symbol, entryOrderId, ids.entry);
      entry = record(checked);
      entryOrderId = entry.orderId === undefined ? entryOrderId : String(entry.orderId);
      entryStatus = statusOf(checked);
    } catch {
      return emit({ state: 'RECONCILIATION_REQUIRED', symbol, clientOrderIds: ids, reason: 'Exchange acknowledgement could not be verified.' });
    }
  }
  if (!entryStatus) {
    return emit({ state: 'RECONCILIATION_REQUIRED', symbol, clientOrderIds: ids, reason: 'Exchange returned an unknown entry status.' });
  }
  await emit({ state: 'ENTRY_SUBMITTED', symbol, clientOrderIds: ids, exchangeOrderIds: { entry: entryOrderId } });

  if (entryStatus === 'NEW' || entryStatus === 'PARTIALLY_FILLED') {
    try {
      await deps.adapter.cancelOrder(symbol, entryOrderId, ids.entry);
      const refreshed = await deps.adapter.getOrderStatus(symbol, entryOrderId, ids.entry);
      entry = record(refreshed);
      entryOrderId = entry.orderId === undefined ? entryOrderId : String(entry.orderId);
      entryStatus = statusOf(refreshed);
      if (!entryStatus || entryStatus === 'NEW' || entryStatus === 'PARTIALLY_FILLED') {
        return emit({ state: 'RECONCILIATION_REQUIRED', symbol, clientOrderIds: ids, exchangeOrderIds: { entry: entryOrderId }, reason: 'Entry remainder cancellation is not confirmed.' });
      }
      await emit({ state: 'ENTRY_CANCELED_REMAINDER', symbol, clientOrderIds: ids, exchangeOrderIds: { entry: entryOrderId } });
    } catch {
      return emit({ state: 'RECONCILIATION_REQUIRED', symbol, clientOrderIds: ids, exchangeOrderIds: { entry: entryOrderId }, reason: 'Entry remainder cancellation or final status check failed.' });
    }
  }

  const executedQuantity = positive(entry.executedQty) ?? 0;
  if (executedQuantity <= 0) {
    return emit({ state: 'ENTRY_NO_FILL', symbol, clientOrderIds: ids, exchangeOrderIds: { entry: entryOrderId }, executedQuantity: 0 });
  }

  const averagePrice = positive(entry.avgPrice);
  if (!averagePrice) {
    return emit({ state: 'RECONCILIATION_REQUIRED', symbol, clientOrderIds: ids, exchangeOrderIds: { entry: entryOrderId }, executedQuantity, reason: 'Exchange confirmed an executed quantity but did not provide a valid average fill price; protection prices cannot be safely validated.' });
  }
  if (long ? !(stop < averagePrice && target > averagePrice) : !(stop > averagePrice && target < averagePrice)) {
    return emit({ state: 'UNPROTECTED_POSITION', symbol, clientOrderIds: ids, exchangeOrderIds: { entry: entryOrderId }, executedQuantity, averagePrice, reason: 'Actual fill average crossed a configured protection level; manual reconciliation is required.' });
  }
  const exitSide = long ? 'SELL' : 'BUY';
  const protectionBase: JsonRecord = {
    symbol, side: exitSide, closePosition: true, workingType: 'MARK_PRICE',
    positionSide: 'BOTH',
  };
  try {
    await deps.adapter.createOrder({ ...protectionBase, type: 'STOP_MARKET', stopPrice: stop, clientOrderId: ids.stop });
    await deps.adapter.createOrder({ ...protectionBase, type: 'TAKE_PROFIT_MARKET', stopPrice: target, clientOrderId: ids.takeProfit });
    await emit({ state: 'PROTECTION_SUBMITTED', symbol, clientOrderIds: ids, exchangeOrderIds: { entry: entryOrderId } });
    const openOrders = await deps.adapter.getOpenOrders(symbol);
    const rows = Array.isArray(openOrders) ? openOrders : [];
    const stopVerified = rows.some(row => isOpenProtection(row, ids.stop, 'STOP_MARKET', exitSide, stop));
    const targetVerified = rows.some(row => isOpenProtection(row, ids.takeProfit, 'TAKE_PROFIT_MARKET', exitSide, target));
    if (!stopVerified || !targetVerified) {
      return emit({ state: 'UNPROTECTED_POSITION', symbol, clientOrderIds: ids, exchangeOrderIds: { entry: entryOrderId }, executedQuantity, averagePrice, reason: 'Exchange-side stop-loss and take-profit were not both visible in open orders.' });
    }
    // Verify protection before the slower fills lookup; accounting never delays protection.
    let fillAccounting: BinanceFillAccounting;
    if (!entryOrderId || !deps.adapter.getFills) {
      fillAccounting = {
        complete: false, fillCount: 0, executedQuantity, quoteQuantity: 0,
        averagePrice: null, realizedPnl: 0, commissionsByAsset: {},
        blockers: ['Execution fill lookup is unavailable; fee accounting remains pending.'],
      };
    } else {
      try {
        fillAccounting = aggregateBinanceFills(await deps.adapter.getFills(symbol, entryOrderId));
        if (fillAccounting.complete && Math.abs(fillAccounting.executedQuantity - executedQuantity) > Math.max(1e-10, executedQuantity * 1e-8)) {
          fillAccounting = { ...fillAccounting, complete: false, blockers: [...fillAccounting.blockers, 'Aggregated trade quantity does not match the acknowledged order executed quantity.'] };
        }
        if (fillAccounting.complete && fillAccounting.averagePrice !== null &&
            Math.abs(fillAccounting.averagePrice - averagePrice) > Math.max(1e-8, averagePrice * 1e-8)) {
          fillAccounting = { ...fillAccounting, complete: false, blockers: [...fillAccounting.blockers, 'Weighted fill price does not match the acknowledged order average price.'] };
        }
      } catch {
        fillAccounting = {
          complete: false, fillCount: 0, executedQuantity, quoteQuantity: 0,
          averagePrice: null, realizedPnl: 0, commissionsByAsset: {},
          blockers: ['Exchange fill lookup failed; fee accounting remains pending.'],
        };
      }
    }
    return emit({
      state: 'PROTECTED', symbol, clientOrderIds: ids,
      exchangeOrderIds: { entry: entryOrderId, stop: String(record(rows.find(row => isOpenProtection(row, ids.stop, 'STOP_MARKET', exitSide, stop))).orderId ?? ''), takeProfit: String(record(rows.find(row => isOpenProtection(row, ids.takeProfit, 'TAKE_PROFIT_MARKET', exitSide, target))).orderId ?? '') },
      executedQuantity, averagePrice, fillAccounting,
    });
  } catch {
    return emit({ state: 'UNPROTECTED_POSITION', symbol, clientOrderIds: ids, exchangeOrderIds: { entry: entryOrderId }, executedQuantity, averagePrice, reason: 'Protection submission or verification failed; position requires immediate reconciliation.' });
  }
}
