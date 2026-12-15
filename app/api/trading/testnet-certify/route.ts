import { NextRequest, NextResponse } from 'next/server';
import { getSessionUserId } from '@/lib/exchange/session';
import { getExchange, ensureExchangeSchema, db } from '@/lib/exchange/db';
import { exchangeManager } from '@/lib/exchange/manager';
import { evaluateTestnetPreflight, evaluateTestnetSymbolFlatness } from '@/lib/exchange/testnet-preflight';
import { runTestnetOrderHarness } from '@/lib/exchange/testnet-order-harness';
import { consumeRateLimit, readBoundedJsonBody } from '@/lib/request-guard';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

function number(value: unknown): number | undefined {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : undefined;
}
function sameOrigin(request: NextRequest): boolean {
  const origin = request.headers.get('origin');
  if (!origin) return true;
  try { return new URL(origin).host.toLowerCase() === request.nextUrl.host.toLowerCase(); }
  catch { return false; }
}

/**
 * Explicit, separately gated Testnet certification endpoint.
 * It never accepts LIVE credentials and is independent from the normal trading route.
 */
export async function POST(request: NextRequest) {
  try {
    if (!sameOrigin(request)) return NextResponse.json({ ok: false, error: 'Cross-origin requests are blocked.' }, { status: 403 });
    if (process.env.DRO_TESTNET_ORDER_HARNESS_ENABLED !== 'true') {
      return NextResponse.json({ ok: false, error: 'Testnet order harness is disabled by the server.' }, { status: 503 });
    }
    const rate = consumeRateLimit(request, 'testnet-order-harness', 3);
    if (!rate.allowed) return NextResponse.json({ ok: false, error: 'Testnet harness rate limit reached.' }, { status: 429 });
    const parsedBody = await readBoundedJsonBody<Record<string, unknown>>(request, 32_000);
    if (!parsedBody.ok) return NextResponse.json({ ok: false, error: parsedBody.error }, { status: parsedBody.status });

    const userId = await getSessionUserId();
    const body = parsedBody.value;
    const exchangeId = String(body.exchangeId || '');
    const symbol = String(body.symbol || '').trim().toUpperCase();
    const side = String(body.side || '').toUpperCase();
    const entryType = String(body.entryType || 'MARKET').toUpperCase();
    const quantity = number(body.quantity);
    const entryPrice = number(body.entryPrice);
    const stopPrice = number(body.stopPrice);
    const takeProfitPrice = number(body.takeProfitPrice);
    const idempotencyKey = String(body.idempotencyKey || '');

    if (!exchangeId || !/^[A-Z0-9]{2,20}$/.test(symbol) || !['BUY', 'SELL'].includes(side) ||
        !['MARKET', 'LIMIT'].includes(entryType) || quantity === undefined || quantity <= 0 ||
        stopPrice === undefined || takeProfitPrice === undefined ||
        !/^[A-Za-z0-9._:-]{8,128}$/.test(idempotencyKey)) {
      return NextResponse.json({ ok: false, error: 'Invalid Testnet harness request.' }, { status: 400 });
    }
    if (entryType === 'LIMIT' && (entryPrice === undefined || entryPrice <= 0)) {
      return NextResponse.json({ ok: false, error: 'LIMIT entry requires a positive entryPrice.' }, { status: 400 });
    }

    const exchange = await getExchange(userId, exchangeId);
    const environment = String(exchange.record.environment || '').toUpperCase();
    const accountType = String(exchange.record.account_type || '').toUpperCase();
    if (environment !== 'TESTNET') return NextResponse.json({ ok: false, error: 'Only an explicitly configured TESTNET connection is accepted.' }, { status: 403 });
    if (accountType !== 'FUTURES') return NextResponse.json({ ok: false, error: 'Only USD-M Futures Testnet connections are supported.' }, { status: 403 });

    const connection = await exchangeManager.test(exchange.record.name, exchange.credentials);
    const markets = connection.ok ? await exchangeManager.markets(exchange.record.name, exchange.credentials) : null;
    const preflight = evaluateTestnetPreflight({
      credentials: { environment, accountType: 'FUTURES' },
      connected: connection.ok,
      permissions: connection.permissions || null,
      markets,
      symbols: [symbol],
    });
    if (!preflight.ready) {
      return NextResponse.json({ ok: false, error: 'Read-only Testnet preflight failed; no order was submitted.', preflight, liveOrdersCreated: false }, { status: 409 });
    }

    const modeResponse = await exchangeManager.positionMode(exchange.record.name, exchange.credentials);
    const positionMode = modeResponse?.dualSidePosition === false ? 'ONE_WAY' : 'HEDGE';
    if (positionMode !== 'ONE_WAY') {
      return NextResponse.json({ ok: false, error: 'Testnet harness requires verified ONE_WAY position mode; no order was submitted.', liveOrdersCreated: false }, { status: 409 });
    }

    // Never add a certification position to an existing position or inherit resting orders.
    // These are fresh exchange snapshots; malformed or unavailable data fails closed.
    const [positionsSnapshot, openOrdersSnapshot] = await Promise.all([
      exchangeManager.positions(exchange.record.name, exchange.credentials),
      exchangeManager.openOrders(exchange.record.name, exchange.credentials, symbol),
    ]);
    const flatness = evaluateTestnetSymbolFlatness({
      symbol,
      positions: positionsSnapshot?.positions,
      openOrders: openOrdersSnapshot,
    });
    if (!flatness.ready) {
      return NextResponse.json({
        ok: false,
        error: 'Testnet certification requires a flat symbol with no existing open orders; no entry order was submitted.',
        flatness,
        liveOrdersCreated: false,
        testnetOrdersMayHaveBeenCreated: false,
      }, { status: 409 });
    }

    const referencePrice = entryType === 'LIMIT' ? entryPrice : number((await exchangeManager.ticker(exchange.record.name, exchange.credentials, symbol))?.lastPrice);
    if (referencePrice === undefined || referencePrice <= 0) {
      return NextResponse.json({ ok: false, error: 'A valid exchange reference price is unavailable; no order was submitted.', liveOrdersCreated: false }, { status: 503 });
    }
    if (quantity * referencePrice > 100) {
      return NextResponse.json({ ok: false, error: 'Testnet certification orders are capped at 100 USDT notional.', liveOrdersCreated: false }, { status: 400 });
    }

    const marketRows = (markets as { symbols?: unknown[] })?.symbols || [];
    const market = marketRows.find(row => row && typeof row === 'object' &&
      String((row as Record<string, unknown>).symbol || '').toUpperCase() === symbol) as { filters?: unknown } | undefined;
    if (!market) return NextResponse.json({ ok: false, error: 'Validated Futures market metadata is unavailable.', liveOrdersCreated: false }, { status: 409 });

    await ensureExchangeSchema();
    const result = await runTestnetOrderHarness({
      environment, accountType, preflightReady: preflight.ready, positionMode,
      idempotencyKey, symbol, side: side as 'BUY' | 'SELL',
      entryType: entryType as 'MARKET' | 'LIMIT', quantity,
      entryPrice, referencePrice, stopPrice, takeProfitPrice, market,
    }, {
      adapter: {
        createOrder: params => exchangeManager.createOrder(exchange.record.name, exchange.credentials, params),
        getOrderStatus: (s, orderId, clientOrderId) => exchangeManager.status(exchange.record.name, exchange.credentials, s, orderId, clientOrderId),
        getOpenOrders: s => exchangeManager.openOrders(exchange.record.name, exchange.credentials, s),
        cancelOrder: (s, orderId, clientOrderId) => exchangeManager.cancel(exchange.record.name, exchange.credentials, s, orderId, clientOrderId),
        getFills: (s, orderId) => exchangeManager.fills(exchange.record.name, exchange.credentials, s, orderId),
      },
      reserveIdempotency: async (_key, ids) => {
        const inserted = await db().query(
          `INSERT INTO trade_commands(user_id,intent,payload,status,idempotency_key)
           VALUES($1,$2,$3::jsonb,$4,$5)
           ON CONFLICT(user_id,idempotency_key) DO NOTHING
           RETURNING id`,
          [userId, 'TESTNET_ORDER_HARNESS', JSON.stringify({ exchangeId, symbol, clientOrderIds: ids, stopPrice, takeProfitPrice }), 'RESERVED', idempotencyKey],
        );
        return inserted.rows.length > 0;
      },
      persist: async event => {
        await db().query(
          `UPDATE trade_commands
           SET status=$1,payload=payload || $2::jsonb,updated_at=now()
           WHERE user_id=$3 AND idempotency_key=$4`,
          [event.state, JSON.stringify({ lastEvent: event }), userId, idempotencyKey],
        );
      },
    });

    const success = result.state === 'PROTECTED' || result.state === 'ENTRY_NO_FILL' || result.state === 'DUPLICATE_REQUEST';
    return NextResponse.json({
      ok: success, harness: result, preflight,
      liveOrdersCreated: false,
      testnetOrdersMayHaveBeenCreated: result.state !== 'DUPLICATE_REQUEST',
    }, { status: success ? 200 : 409, headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    return NextResponse.json({
      ok: false,
      error: error instanceof Error ? error.message : 'Testnet harness failed safely.',
      liveOrdersCreated: false,
    }, { status: 502, headers: { 'Cache-Control': 'no-store' } });
  }
}
