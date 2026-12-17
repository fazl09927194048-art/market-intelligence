import { NextRequest, NextResponse } from 'next/server';
import { getSessionUserId } from '@/lib/exchange/session';
import { db, ensureExchangeSchema, getExchange, withExchangeReconciliationLock, ReconciliationLockUnavailableError } from '@/lib/exchange/db';
import { exchangeManager } from '@/lib/exchange/manager';
import { consumeRateLimit } from '@/lib/request-guard';
import { isSameOriginRequest } from '@/lib/origin-guard';
import { buildRecoveryFindings, normalizeRecoveryPositions } from '@/lib/trade-recovery';

export const dynamic = 'force-dynamic';

export async function POST(req: NextRequest) {
  if (!isSameOriginRequest(req)) return NextResponse.json({ ok: false, error: 'Cross-origin recovery requests are blocked.' }, { status: 403 });
  const rate = consumeRateLimit(req, 'trading-smart-recovery', 10);
  if (!rate.allowed) return NextResponse.json({ ok: false, error: 'RATE_LIMITED', retryAfter: rate.retryAfter }, { status: 429, headers: { 'Retry-After': String(rate.retryAfter), 'Cache-Control': 'no-store' } });

  try {
    const userId = await getSessionUserId();
    const body = await req.json().catch(() => ({}));
    let exchangeId = String(body?.exchangeId || '').trim();
    if (!exchangeId) {
      const rows = await db().query('SELECT id FROM exchanges WHERE user_id=$1 ORDER BY created_at DESC', [userId]);
      if (rows.rows.length !== 1) return NextResponse.json({ ok: false, error: 'Select exchangeId when zero or multiple exchange connections exist.' }, { status: 409 });
      exchangeId = String(rows.rows[0].id);
    }

    const result = await withExchangeReconciliationLock(userId, exchangeId, async () => {
      await ensureExchangeSchema();
      const exchange = await getExchange(userId, exchangeId);
      const positionResponse = await exchangeManager.positions(exchange.record.name, exchange.credentials);
      const remotePositions: Array<{ symbol: string; side: 'LONG' | 'SHORT'; quantity: number; raw: any }> = normalizeRecoveryPositions(positionResponse);
      const [openOrders, protectionSnapshots] = await Promise.all([
        exchangeManager.openOrders(exchange.record.name, exchange.credentials),
        Promise.all([...new Set<string>(remotePositions.map((position: { symbol: string }) => position.symbol))].map((symbol: string) =>
          exchangeManager.protectionOrders(exchange.record.name, exchange.credentials, symbol)
        )),
      ]);
      if (!Array.isArray(openOrders)) throw new Error('Open-order snapshot is malformed; recovery cannot be certified.');
      const protection = {
        complete: protectionSnapshots.every(snapshot => snapshot?.complete === true),
        orders: protectionSnapshots.flatMap(snapshot => Array.isArray(snapshot?.orders) ? snapshot.orders : []),
        blockers: protectionSnapshots.flatMap(snapshot => Array.isArray(snapshot?.blockers) ? snapshot.blockers : []),
      };
      const local = await db().query(
        "SELECT id,symbol,side,state,filled_quantity,original_quantity,remaining_quantity,exchange_order_id FROM trades WHERE user_id=$1 AND exchange_id=$2 AND parent_trade_id IS NULL ORDER BY created_at DESC LIMIT 201",
        [userId, exchangeId]
      );
      if (local.rows.length > 200) throw new Error('Local trade snapshot exceeded the 200-record safety limit; narrow or paginate reconciliation before trusting this result.');
      const findings = buildRecoveryFindings({ remotePositions, localTrades: local.rows, protection });
      for (const finding of findings) {
        const dedupeKey = 'SMART_RECOVERY:' + exchangeId + ':' + finding.code + ':' + finding.symbol + ':' + finding.side;
        await db().query(
          "INSERT INTO trade_alerts(user_id,alert_type,severity,message,dedupe_key) VALUES($1,$2,$3,$4,$5) ON CONFLICT(user_id,dedupe_key) DO UPDATE SET severity=EXCLUDED.severity,message=EXCLUDED.message",
          [userId, finding.code, finding.severity, finding.message, dedupeKey]
        );
      }
      return {
        exchange: exchange.record.name,
        environment: exchange.record.environment,
        accountType: exchange.record.account_type,
        checkedAt: new Date().toISOString(),
        remotePositionCount: remotePositions.length,
        localTradeCount: local.rows.length,
        openOrderCount: Array.isArray(openOrders) ? openOrders.length : null,
        protectionSnapshot: {
          complete: protection?.complete === true,
          orderCount: Array.isArray(protection?.orders) ? protection.orders.length : null,
          blockers: Array.isArray(protection?.blockers) ? protection.blockers : []
        },
        findings,
        recoveryClear: findings.length === 0 && protection?.complete === true,
        actionsTaken: []
      };
    });

    return NextResponse.json({ ok: true, recovery: result, executionEnabled: false }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    if (error instanceof ReconciliationLockUnavailableError) {
      return NextResponse.json({ ok: false, error: error.message, code: 'RECONCILIATION_IN_PROGRESS' }, { status: 409, headers: { 'Retry-After': '3', 'Cache-Control': 'no-store' } });
    }
    return NextResponse.json({ ok: false, error: error instanceof Error ? error.message : 'Smart recovery failed safely.', executionEnabled: false }, { status: 502, headers: { 'Cache-Control': 'no-store' } });
  }
}
