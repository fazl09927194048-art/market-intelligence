import { NextRequest, NextResponse } from 'next/server';
import { getSessionUserId } from '@/lib/exchange/session';
import { getExchange, ensureExchangeSchema, db } from '@/lib/exchange/db';
import { exchangeManager } from '@/lib/exchange/manager';
import { consumeRateLimit } from '@/lib/request-guard';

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
         AND status IN ('RESERVED','ENTRY_SUBMITTED','ENTRY_CANCELED_REMAINDER','PROTECTION_SUBMITTED',
                        'UNPROTECTED_POSITION','RECONCILIATION_REQUIRED','CLOSE_SUBMISSION_STARTED')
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
        } catch {
          return { requestedClientOrderId: id, order: null, lookup: 'UNAVAILABLE_OR_NOT_FOUND' as const };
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
      const entrySide = String(observations[0]?.order?.side ?? '').toUpperCase();
      const expectedExitSide = entrySide === 'BUY' ? 'SELL' : entrySide === 'SELL' ? 'BUY' : '';
      const isProtection = (row: Record<string, unknown>, id: string, type: string) =>
        clientId(row) === id &&
        String(row.type ?? '').toUpperCase() === type &&
        String(row.status ?? '').toUpperCase() === 'NEW' &&
        String(row.side ?? '').toUpperCase() === expectedExitSide &&
        String(row.positionSide ?? 'BOTH').toUpperCase() === 'BOTH' &&
        (row.closePosition === true || String(row.closePosition).toLowerCase() === 'true');
      const protections = command.intent === 'TESTNET_ORDER_HARNESS'
        ? {
            stopVisible: openOrdersAvailable && openOrders.some(row => isProtection(row, String(ids.stop ?? ''), 'STOP_MARKET')),
            takeProfitVisible: openOrdersAvailable && openOrders.some(row => isProtection(row, String(ids.takeProfit ?? ''), 'TAKE_PROFIT_MARKET')),
            expectedExitSide: expectedExitSide || null,
          }
        : null;
      const positionAmount = position?.positionAmt === undefined ? 0 : Number(position.positionAmt);
      const positionDirectionMatches = !Number.isFinite(positionAmount) || positionAmount === 0 || !entrySide
        ? null
        : entrySide === 'BUY' ? positionAmount > 0 : positionAmount < 0;
      const conclusive = observations.every(item => item.lookup === 'FOUND') && openOrdersAvailable &&
        positionsAvailable && Number.isFinite(positionAmount);
      const livePosition = Number.isFinite(positionAmount) && positionAmount !== 0;
      const protectionMissing = command.intent === 'TESTNET_ORDER_HARNESS' && livePosition &&
        protections !== null && (!protections.stopVisible || !protections.takeProfitVisible);
      const state = !conclusive ? 'RECONCILIATION_REQUIRED'
        : positionDirectionMatches === false ? 'POSITION_SIDE_MISMATCH'
        : protectionMissing ? 'UNPROTECTED_POSITION'
        : 'OBSERVATIONS_COMPLETE_REVIEW_REQUIRED';
      reports.push({
        commandId: command.id, intent: command.intent, localState: command.status, symbol,
        exchangeEnvironment: 'TESTNET', orders: observations,
        openOrdersAvailable, openOrderCount: openOrdersAvailable ? openOrders.length : null,
        protections, position: positionsAvailable ? {
          amount: position?.positionAmt === undefined ? '0' : String(position.positionAmt),
          entryPrice: position?.entryPrice === undefined ? null : String(position.entryPrice),
          leverage: position?.leverage === undefined ? null : String(position.leverage),
          directionMatchesEntry: positionDirectionMatches,
        } : null,
        state, conclusive, foundOrderLookups: foundOrders.length,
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
