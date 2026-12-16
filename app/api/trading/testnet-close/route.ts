import { createHash } from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import { getSessionUserId } from '@/lib/exchange/session';
import { getExchange, ensureExchangeSchema, db, withExchangeReconciliationLock } from '@/lib/exchange/db';
import { exchangeManager } from '@/lib/exchange/manager';
import { buildFuturesReduceOnlyClosePlan } from '@/lib/exchange/reduce-only-close';
import { aggregateBinanceFills, matchesBinanceOrderExecution } from '@/lib/exchange/fill-accounting';
import { consumeRateLimit, readBoundedJsonBody } from '@/lib/request-guard';
import { isSameOriginRequest } from '@/lib/origin-guard';
import { assessTestnetCloseProtection } from '@/lib/exchange/testnet-close-protection';
import { parseExchangeNumber } from '@/lib/exchange/strict-number';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

function num(value: unknown): number | null {
  return parseExchangeNumber(value);
}


export async function POST(request: NextRequest) {
  try {
    if (!isSameOriginRequest(request)) return NextResponse.json({ ok: false, error: 'Cross-origin requests are blocked.' }, { status: 403 });
    if (process.env.DRO_TESTNET_ORDER_HARNESS_ENABLED !== 'true') {
      return NextResponse.json({ ok: false, error: 'Testnet close harness is disabled by the server.' }, { status: 503 });
    }
    const rate = consumeRateLimit(request, 'testnet-partial-close', 3);
    if (!rate.allowed) return NextResponse.json({ ok: false, error: 'Testnet close rate limit reached.' }, { status: 429 });
    const parsedBody = await readBoundedJsonBody<Record<string, unknown>>(request, 16_000);
    if (!parsedBody.ok) return NextResponse.json({ ok: false, error: parsedBody.error }, { status: parsedBody.status });

    const userId = await getSessionUserId();
    const body = parsedBody.value;
    const exchangeId = String(body.exchangeId || '');
    const symbol = String(body.symbol || '').trim().toUpperCase();
    const quantity = num(body.quantity);
    const idempotencyKey = String(body.idempotencyKey || '');
    if (!exchangeId || !/^[A-Z0-9]{2,20}$/.test(symbol) || quantity === null || quantity <= 0 ||
        !/^[A-Za-z0-9._:-]{8,128}$/.test(idempotencyKey)) {
      return NextResponse.json({ ok: false, error: 'Invalid partial-close request.' }, { status: 400 });
    }

    const exchange = await getExchange(userId, exchangeId);
    if (String(exchange.record.environment).toUpperCase() !== 'TESTNET' ||
        String(exchange.record.account_type).toUpperCase() !== 'FUTURES') {
      return NextResponse.json({ ok: false, error: 'Only explicitly configured Futures TESTNET connections are accepted.' }, { status: 403 });
    }
    return await withExchangeReconciliationLock(userId, exchangeId, async () => {
    const connection = await exchangeManager.test(exchange.record.name, exchange.credentials);
    if (!connection.ok || !connection.permissions?.accountRead || !connection.permissions?.trading) {
      return NextResponse.json({ ok: false, error: 'Testnet account read/trading permission preflight failed.' }, { status: 409 });
    }
    const mode = await exchangeManager.positionMode(exchange.record.name, exchange.credentials);
    if (mode?.dualSidePosition !== false) {
      return NextResponse.json({ ok: false, error: 'Only verified ONE_WAY mode is supported; no order was submitted.' }, { status: 409 });
    }

    const [positionsResponse, markets, ticker] = await Promise.all([
      exchangeManager.positions(exchange.record.name, exchange.credentials),
      exchangeManager.markets(exchange.record.name, exchange.credentials),
      exchangeManager.ticker(exchange.record.name, exchange.credentials, symbol),
    ]);
    const positions = Array.isArray(positionsResponse?.positions) ? positionsResponse.positions : [];
    const position = positions.find((row: Record<string, unknown>) => String(row.symbol || '').toUpperCase() === symbol);
    const positionAmount = num(position?.positionAmt);
    const referencePrice = num(ticker?.lastPrice);
    const market = (markets?.symbols || []).find((row: Record<string, unknown>) => String(row.symbol || '').toUpperCase() === symbol);
    if (positionAmount === null || referencePrice === null || !market) {
      return NextResponse.json({ ok: false, error: 'Current exchange position or market reference data is unavailable.' }, { status: 409 });
    }
    if (quantity * referencePrice > 100) {
      return NextResponse.json({ ok: false, error: 'Testnet partial-close notional is capped at 100 USDT.' }, { status: 400 });
    }
    const certification = await db().query(
      `SELECT payload FROM trade_commands
       WHERE user_id=$1 AND intent='TESTNET_ORDER_HARNESS' AND status='PROTECTED'
         AND payload->>'exchangeId'=$2 AND UPPER(payload->>'symbol')=$3
       ORDER BY updated_at DESC LIMIT 1`,
      [userId, exchangeId, symbol],
    );
    const certifiedPayload = certification.rows[0]?.payload && typeof certification.rows[0].payload === 'object'
      ? certification.rows[0].payload as Record<string, unknown> : {};
    const certifiedIds = certifiedPayload.clientOrderIds && typeof certifiedPayload.clientOrderIds === 'object'
      ? certifiedPayload.clientOrderIds as Record<string, unknown> : {};
    const stopClientOrderId = String(certifiedIds.stop || '');
    const takeProfitClientOrderId = String(certifiedIds.takeProfit || '');
    const entryClientOrderId = String(certifiedIds.entry || '');
    const expectedStopPrice = num(certifiedPayload.stopPrice);
    const expectedTakeProfitPrice = num(certifiedPayload.takeProfitPrice);
    if (!entryClientOrderId || !stopClientOrderId || !takeProfitClientOrderId ||
        expectedStopPrice === null || expectedTakeProfitPrice === null) {
      return NextResponse.json({ ok: false, error: 'A previously verified protected Testnet position is required before closing; no order was submitted.', liveOrdersCreated: false }, { status: 409 });
    }
    let entrySnapshot: any;
    let beforeOpenOrdersRaw: unknown;
    try {
      [entrySnapshot, beforeOpenOrdersRaw] = await Promise.all([
        exchangeManager.status(exchange.record.name, exchange.credentials, symbol, undefined, entryClientOrderId),
        exchangeManager.openOrders(exchange.record.name, exchange.credentials, symbol),
      ]);
    } catch {
      return NextResponse.json({ ok: false, error: 'Could not verify the original entry and active protection orders; no close order was submitted.', liveOrdersCreated: false }, { status: 409 });
    }
    const beforeOpenOrders = Array.isArray(beforeOpenOrdersRaw) ? beforeOpenOrdersRaw as Record<string, unknown>[] : [];
    const beforeProtection = assessTestnetCloseProtection({
      phase: 'BEFORE_CLOSE',
      entrySide: String(entrySnapshot?.side || ''),
      positionAmount,
      openOrders: beforeOpenOrders,
      openOrdersAvailable: Array.isArray(beforeOpenOrdersRaw),
      clientOrderIds: { stop: stopClientOrderId, takeProfit: takeProfitClientOrderId },
      expectedPrices: { stop: expectedStopPrice, takeProfit: expectedTakeProfitPrice },
    });
    if (!beforeProtection.ok) {
      return NextResponse.json({
        ok: false, state: 'UNPROTECTED_POSITION',
        error: 'The current Testnet position does not have both verified native protections; close was blocked.',
        protection: beforeProtection, liveOrdersCreated: false, testnetOrdersMayHaveBeenCreated: false,
      }, { status: 409 });
    }

    const positionSide = String(position?.positionSide || '');
    if (positionSide !== 'BOTH') {
      return NextResponse.json({ ok: false, error: 'Exchange position side is not explicitly verified as BOTH; no order was submitted.' }, { status: 409 });
    }
    const plan = buildFuturesReduceOnlyClosePlan({
      symbol, positionAmount, requestedQuantity: quantity, referencePrice, market,
      positionMode: 'ONE_WAY', positionSide: 'BOTH',
    });
    if (!plan.ok || !plan.order) {
      return NextResponse.json({ ok: false, error: 'Partial-close request failed exchange position/filter validation.', blockers: plan.blockers }, { status: 409 });
    }

    await ensureExchangeSchema();
    const digest = createHash('sha256').update('close:' + idempotencyKey).digest('hex').slice(0, 20).toUpperCase();
    const clientOrderId = 'DROTN_C_' + digest;
    const reserved = await db().query(
      `INSERT INTO trade_commands(user_id,intent,payload,status,idempotency_key)
       VALUES($1,$2,$3::jsonb,$4,$5)
       ON CONFLICT(user_id,idempotency_key) DO NOTHING RETURNING id`,
      [userId, 'TESTNET_PARTIAL_CLOSE', JSON.stringify({ exchangeId, symbol, quantity, clientOrderId }), 'RESERVED', idempotencyKey],
    );
    if (!reserved.rows.length) {
      return NextResponse.json({ ok: false, duplicate: true, error: 'Idempotency key already used; no second close order was submitted.', liveOrdersCreated: false }, { status: 409 });
    }

    const persist = async (status: string, payload: Record<string, unknown>) => {
      await db().query(
        `UPDATE trade_commands SET status=$1,payload=payload || $2::jsonb,updated_at=now()
         WHERE user_id=$3 AND idempotency_key=$4`,
        [status, JSON.stringify(payload), userId, idempotencyKey],
      );
    };
    await persist('CLOSE_SUBMISSION_STARTED', { beforePositionAmount: positionAmount });

    let acknowledgement: any;
    try {
      acknowledgement = await exchangeManager.createOrder(exchange.record.name, exchange.credentials, {
        ...plan.order, clientOrderId, newOrderRespType: 'RESULT',
      });
    } catch {
      try {
        acknowledgement = await exchangeManager.status(exchange.record.name, exchange.credentials, symbol, undefined, clientOrderId);
      } catch {
        await persist('RECONCILIATION_REQUIRED', { reason: 'Close submission outcome is ambiguous; no blind retry was attempted.' });
        return NextResponse.json({ ok: false, state: 'RECONCILIATION_REQUIRED', liveOrdersCreated: false, testnetOrdersMayHaveBeenCreated: true }, { status: 409 });
      }
    }

    const orderId = acknowledgement?.orderId === undefined ? undefined : String(acknowledgement.orderId);
    const status = String(acknowledgement?.status || '').toUpperCase();
    const executedQuantity = num(acknowledgement?.executedQty);
    if (!orderId || !['FILLED', 'PARTIALLY_FILLED', 'NEW'].includes(status) || executedQuantity === null) {
      await persist('RECONCILIATION_REQUIRED', { orderId, acknowledgementStatus: status, reason: 'Exchange close acknowledgement is incomplete.' });
      return NextResponse.json({ ok: false, state: 'RECONCILIATION_REQUIRED', liveOrdersCreated: false, testnetOrdersMayHaveBeenCreated: true }, { status: 409 });
    }
    if (status === 'NEW' || executedQuantity <= 0) {
      await persist('RECONCILIATION_REQUIRED', { orderId, acknowledgementStatus: status, executedQuantity, reason: 'Market close was not confirmed filled.' });
      return NextResponse.json({ ok: false, state: 'RECONCILIATION_REQUIRED', liveOrdersCreated: false, testnetOrdersMayHaveBeenCreated: true }, { status: 409 });
    }

    let fills: unknown;
    let updatedOrder: any;
    let updatedPositions: any;
    try {
      let openOrdersAfterRaw: unknown;
      [fills, updatedOrder, updatedPositions, openOrdersAfterRaw] = await Promise.all([
        exchangeManager.fills(exchange.record.name, exchange.credentials, symbol, orderId),
        exchangeManager.status(exchange.record.name, exchange.credentials, symbol, orderId, clientOrderId),
        exchangeManager.positions(exchange.record.name, exchange.credentials),
        exchangeManager.openOrders(exchange.record.name, exchange.credentials, symbol),
      ]);
      (updatedOrder as Record<string, unknown>).__openOrdersAfter = openOrdersAfterRaw;
    } catch {
      await persist('RECONCILIATION_REQUIRED', {
        orderId, acknowledgementStatus: status,
        reason: 'Close order was submitted but fills/order/position reconciliation could not be completed.',
      });
      return NextResponse.json({
        ok: false, state: 'RECONCILIATION_REQUIRED', orderId,
        liveOrdersCreated: false, testnetOrdersMayHaveBeenCreated: true,
      }, { status: 409 });
    }
    const accounting = aggregateBinanceFills(fills);
    const updatedPositionRows = Array.isArray(updatedPositions?.positions) ? updatedPositions.positions : [];
    const updatedPosition = updatedPositionRows.find((row: Record<string, unknown>) => String(row.symbol || '').toUpperCase() === symbol);
    const afterAmount = num(updatedPosition?.positionAmt);
    const filled = num(updatedOrder?.executedQty);
    const expectedExecutedQuantity = filled ?? executedQuantity;
    const expectedAveragePrice = num(updatedOrder?.avgPrice);
    const expectedMagnitude = Math.max(0, Math.abs(positionAmount) - expectedExecutedQuantity);
    const actualMagnitude = afterAmount === null ? null : Math.abs(afterAmount);
    const tolerance = Math.max(1e-8, Math.abs(positionAmount) * 1e-6);
    const sameDirection = afterAmount !== null && (afterAmount === 0 || Math.sign(afterAmount) === Math.sign(positionAmount));
    const positionReconciled = actualMagnitude !== null && sameDirection && Math.abs(actualMagnitude - expectedMagnitude) <= tolerance;
    const accountingReconciled = matchesBinanceOrderExecution(
      accounting, expectedExecutedQuantity, expectedAveragePrice,
    );
    const finalStatus = String(updatedOrder?.status || '').toUpperCase();
    const openOrdersAfterRaw = (updatedOrder as Record<string, unknown>).__openOrdersAfter;
    const openOrdersAfter = Array.isArray(openOrdersAfterRaw) ? openOrdersAfterRaw as Record<string, unknown>[] : [];
    const afterProtection = assessTestnetCloseProtection({
      phase: 'AFTER_CLOSE',
      entrySide: String(entrySnapshot?.side || ''),
      positionAmount: afterAmount,
      openOrders: openOrdersAfter,
      openOrdersAvailable: Array.isArray(openOrdersAfterRaw),
      clientOrderIds: { stop: stopClientOrderId, takeProfit: takeProfitClientOrderId },
      expectedPrices: { stop: expectedStopPrice, takeProfit: expectedTakeProfitPrice },
    });
    const confirmed = ['FILLED', 'PARTIALLY_FILLED'].includes(finalStatus) &&
      positionReconciled && accountingReconciled && afterProtection.ok;
    await persist(confirmed ? 'CLOSE_RECONCILED' : 'RECONCILIATION_REQUIRED', {
      orderId, finalStatus, executedQuantity: expectedExecutedQuantity,
      averagePrice: accounting.averagePrice, fillAccounting: accounting,
      feesComplete: accounting.complete, accountingReconciled,
      commissionsByAsset: accounting.commissionsByAsset,
      realizedPnlFromFills: accounting.realizedPnl, beforePositionAmount: positionAmount,
      afterPositionAmount: afterAmount, positionReconciled, beforeProtection, afterProtection,
      reason: confirmed ? null : 'Order status, complete fill accounting, weighted average price, resulting position and native protection state must all reconcile.',
    });

    return NextResponse.json({
      ok: confirmed, state: confirmed ? 'CLOSE_RECONCILED' : 'RECONCILIATION_REQUIRED',
      order: { orderId, status: finalStatus, executedQuantity: filled ?? executedQuantity, averagePrice: accounting.averagePrice },
      position: { before: positionAmount, after: afterAmount, reconciled: positionReconciled },
      protection: { before: beforeProtection, after: afterProtection },
      fees: { complete: accounting.complete, commissionsByAsset: accounting.commissionsByAsset, blockers: accounting.blockers },
      realizedPnlFromFills: accounting.realizedPnl,
      liveOrdersCreated: false, testnetOrdersMayHaveBeenCreated: true,
    }, { status: confirmed ? 200 : 409, headers: { 'Cache-Control': 'no-store' } });
    });
  } catch (error) {
    return NextResponse.json({
      ok: false, error: error instanceof Error ? error.message : 'Testnet partial close failed safely.',
      liveOrdersCreated: false,
    }, { status: 502, headers: { 'Cache-Control': 'no-store' } });
  }
}
