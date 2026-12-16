import { NextRequest, NextResponse } from 'next/server';
import { getSessionUserId } from '@/lib/exchange/session';
import { getExchange, ensureExchangeSchema, db } from '@/lib/exchange/db';
import { exchangeManager } from '@/lib/exchange/manager';
import { consumeRateLimit } from '@/lib/request-guard';
import { assessTestnetReconciliation } from '@/lib/exchange/testnet-reconciliation';
import { aggregateBinanceFills, matchesBinanceOrderExecution } from '@/lib/exchange/fill-accounting';
import { classifyBinanceOrderLookupError } from '@/lib/exchange/order-lookup';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

type Row = { id: string; intent: string; status: string; payload: Record<string, unknown>; updated_at: string };
function object(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
}
function rowsOf(value: unknown): Record<string, unknown>[] {
  if (Array.isArray(value)) return value.map(object);
  const wrapped = object(value);
  if (Array.isArray(wrapped.orders)) return wrapped.orders.map(object);
  if (Array.isArray(wrapped.data)) return wrapped.data.map(object);
  return [];
}
function clientId(row: Record<string, unknown>): string {
  return String(row.clientOrderId ?? row.origClientOrderId ?? row.newClientOrderId ?? '');
}

function orderStatus(value: unknown): string | null {
  const status = String(object(value).status ?? '').toUpperCase();
  return status || null;
}
function safeOrderView(value: unknown) {
  const row = object(value);
  return {
    orderId: row.orderId === undefined ? null : String(row.orderId),
    clientOrderId: clientId(row) || null,
    status: orderStatus(row),
    executedQty: row.executedQty === undefined ? null : String(row.executedQty),
    avgPrice: row.avgPrice === undefined ? null : String(row.avgPrice),
    side: row.side === undefined ? null : String(row.side).toUpperCase(),
    type: row.type === undefined ? null : String(row.type).toUpperCase(),
    positionSide: row.positionSide === undefined ? null : String(row.positionSide).toUpperCase(),
    closePosition: row.closePosition === undefined ? null : String(row.closePosition).toLowerCase() === 'true',
    stopPrice: row.stopPrice === undefined ? null : String(row.stopPrice),
    workingType: row.workingType === undefined ? null : String(row.workingType).toUpperCase(),
  };
}

/**
 * Read-only restart recovery inspection. It never submits, cancels, or edits orders.
 * Any inconclusive exchange response remains explicitly unresolved.
 */
export async function GET(request: NextRequest) {
  try {
    const rate = consumeRateLimit(request, 'testnet-reconciliation-inspect', 8);
    if (!rate.allowed) return NextResponse.json({ ok: false, error: 'Reconciliation inspection rate limit reached.' }, { status: 429 });
    const userId = await getSessionUserId();
    await ensureExchangeSchema();
    const result = await db().query(
      `SELECT id,intent,status,payload,updated_at
       FROM trade_commands
       WHERE user_id=$1
         AND intent IN ('TESTNET_ORDER_HARNESS','TESTNET_PARTIAL_CLOSE')
         AND status IN ('RESERVED','ENTRY_SUBMITTED','ENTRY_CANCELED_REMAINDER','PROTECTION_SUBMITTED','PROTECTED',
                        'UNPROTECTED_POSITION','RECONCILIATION_REQUIRED','CLOSE_SUBMISSION_STARTED','CLOSE_RECONCILED')
       ORDER BY updated_at ASC
       LIMIT 50`,
      [userId],
    );
    const commands = result.rows as Row[];
    const reports = [];
    for (const command of commands) {
      const payload = object(command.payload);
      const exchangeId = String(payload.exchangeId ?? '');
      const symbol = String(payload.symbol ?? '').toUpperCase();
      if (!exchangeId || !/^[A-Z0-9]{2,20}$/.test(symbol)) {
        reports.push({ commandId: command.id, intent: command.intent, localState: command.status, state: 'LOCAL_RECORD_INVALID', conclusive: false });
        continue;
      }
      const exchange = await getExchange(userId, exchangeId);
      if (String(exchange.record.environment).toUpperCase() !== 'TESTNET' ||
          String(exchange.record.account_type).toUpperCase() !== 'FUTURES') {
        reports.push({ commandId: command.id, intent: command.intent, localState: command.status, symbol, state: 'ENVIRONMENT_MISMATCH', conclusive: false });
        continue;
      }
      const ids = object(payload.clientOrderIds);
      const closeClientId = String(payload.clientOrderId ?? '');
      const clientIds = command.intent === 'TESTNET_PARTIAL_CLOSE'
        ? [closeClientId]
        : [String(ids.entry ?? ''), String(ids.stop ?? ''), String(ids.takeProfit ?? '')].filter(Boolean);
      if (clientIds.length === 0 || clientIds.some(id => !id)) {
        reports.push({ commandId: command.id, intent: command.intent, localState: command.status, symbol, state: 'LOCAL_CLIENT_IDS_MISSING', conclusive: false });
        continue;
      }
      const observations = await Promise.all(clientIds.map(async id => {
        try {
          const value = await exchangeManager.status(exchange.record.name, exchange.credentials, symbol, undefined, id);
          return { requestedClientOrderId: id, order: safeOrderView(value), lookup: 'FOUND' as const };
        } catch (error) {
          return { requestedClientOrderId: id, order: null, lookup: classifyBinanceOrderLookupError(error) };
        }
      }));
      let openOrders: Record<string, unknown>[] = [];
      let position: Record<string, unknown> | null = null;
      let openOrdersAvailable = false;
      let positionsAvailable = false;
      try {
        openOrders = rowsOf(await exchangeManager.openOrders(exchange.record.name, exchange.credentials, symbol));
        openOrdersAvailable = true;
      } catch { /* report inconclusive below */ }
      try {
        const response = object(await exchangeManager.positions(exchange.record.name, exchange.credentials));
        const positions = Array.isArray(response.positions) ? response.positions.map(object) : [];
        position = positions.find(row => String(row.symbol ?? '').toUpperCase() === symbol) ?? null;
        positionsAvailable = true;
      } catch { /* report inconclusive below */ }

      const foundOrders = observations.filter(item => item.lookup === 'FOUND');
      // Restart inspection also rebuilds execution accounting from exchange fills.
      // This is read-only and intentionally does not mutate the durable command.
      let executionAccounting: ReturnType<typeof aggregateBinanceFills> | null = null;
      const executionObservation = observations.find(item =>
        item.lookup === 'FOUND' &&
        item.order &&
        Number(item.order.executedQty) > 0 &&
        (command.intent === 'TESTNET_PARTIAL_CLOSE'
          ? item.requestedClientOrderId === closeClientId
          : item.requestedClientOrderId === String(ids.entry ?? '')),
      );
      const executionOrderId = executionObservation?.order?.orderId;
      if (executionOrderId) {
        try {
          executionAccounting = aggregateBinanceFills(
            await exchangeManager.fills(exchange.record.name, exchange.credentials, symbol, executionOrderId),
          );
          const expectedQty = Number(executionObservation?.order?.executedQty);
          const expectedAverage = Number(executionObservation?.order?.avgPrice);
          if (executionAccounting.complete &&
              (!Number.isFinite(expectedQty) || Math.abs(executionAccounting.executedQuantity - expectedQty) > Math.max(1e-10, expectedQty * 1e-8))) {
            executionAccounting = { ...executionAccounting, complete: false, blockers: [...executionAccounting.blockers, 'Aggregated fill quantity differs from the exchange order status.'] };
          }
          if (executionAccounting.complete && Number.isFinite(expectedAverage) && expectedAverage > 0 &&
              executionAccounting.averagePrice !== null &&
              Math.abs(executionAccounting.averagePrice - expectedAverage) > Math.max(1e-8, expectedAverage * 1e-8)) {
            executionAccounting = { ...executionAccounting, complete: false, blockers: [...executionAccounting.blockers, 'Weighted fill price differs from the exchange order average price.'] };
          }
        } catch {
          executionAccounting = aggregateBinanceFills(null);
        }
      }
      const assessment = assessTestnetReconciliation({
        intent: command.intent,
        clientOrderIds: { entry: String(ids.entry ?? ''), stop: String(ids.stop ?? ''), takeProfit: String(ids.takeProfit ?? '') },
        expectedProtectionPrices: { stop: Number(payload.stopPrice), takeProfit: Number(payload.takeProfitPrice) },
        observations,
        openOrders,
        openOrdersAvailable,
        position,
        positionsAvailable,
      });
      const executionAccountingRequired = Number(executionObservation?.order?.executedQty ?? 0) > 0;
      const executionAccountingReconciled = !executionAccountingRequired ||
        (executionAccounting !== null && matchesBinanceOrderExecution(
          executionAccounting,
          Number(executionObservation?.order?.executedQty),
          Number(executionObservation?.order?.avgPrice),
        ));
      const conclusive = assessment.conclusive && executionAccountingReconciled;
      const reconciliationState = conclusive ? assessment.state : 'RECONCILIATION_REQUIRED';
      reports.push({
        commandId: command.id, intent: command.intent, localState: command.status, symbol,
        exchangeEnvironment: 'TESTNET', orders: observations,
        openOrdersAvailable, openOrderCount: openOrdersAvailable ? openOrders.length : null,
        protections: assessment.protections,
        position: positionsAvailable ? assessment.position : null,
        entryFill: assessment.entryFill, executionAccounting,
        executionAccountingRequired, executionAccountingReconciled,
        state: reconciliationState, conclusive, foundOrderLookups: foundOrders.length,
        note: 'Read-only inspection only. No order was submitted, canceled, or modified; local command state was not changed.',
      });
    }
    return NextResponse.json({
      ok: true, mode: 'READ_ONLY', count: reports.length, reports,
      truncated: commands.length === 50,
      note: 'A missing order lookup may mean not found or temporarily unavailable. This endpoint never retries submissions or changes exchange state.',
    }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    return NextResponse.json({ ok: false, error: error instanceof Error ? error.message : 'Read-only reconciliation inspection failed.' }, { status: 502, headers: { 'Cache-Control': 'no-store' } });
  }
}
