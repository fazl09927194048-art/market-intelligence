import { NextRequest, NextResponse } from 'next/server';
import { consumeRateLimit } from '@/lib/request-guard';
import { getSessionUserId } from '@/lib/exchange/session';
import { db, ensureExchangeSchema } from '@/lib/exchange/db';

export const dynamic = 'force-dynamic';
const EXIT_FEE_RATE = 0.0005;

async function ensureSchema() {
  await ensureExchangeSchema();
  await db().query(`
    CREATE TABLE IF NOT EXISTS demo_accounts (
      user_id TEXT PRIMARY KEY, currency TEXT NOT NULL DEFAULT 'USD',
      balance NUMERIC(18,8) NOT NULL DEFAULT 0, total_funded NUMERIC(18,8) NOT NULL DEFAULT 0,
      next_funding_at TIMESTAMPTZ NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE TABLE IF NOT EXISTS demo_ledger (
      id BIGSERIAL PRIMARY KEY, user_id TEXT NOT NULL, entry_type TEXT NOT NULL,
      amount NUMERIC(18,8) NOT NULL, balance_after NUMERIC(18,8) NOT NULL,
      reference TEXT UNIQUE, description TEXT NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    DO $migration$
    DECLARE current_def TEXT;
    BEGIN
      SELECT pg_get_constraintdef(oid) INTO current_def
      FROM pg_constraint
      WHERE conrelid='demo_ledger'::regclass AND conname='demo_ledger_entry_type_check';
      IF current_def IS NULL OR position('TRADE_OPEN' IN current_def)=0 THEN
        ALTER TABLE demo_ledger DROP CONSTRAINT IF EXISTS demo_ledger_entry_type_check;
        ALTER TABLE demo_ledger ADD CONSTRAINT demo_ledger_entry_type_check
          CHECK (entry_type IN ('WEEKLY_FUNDING','REALIZED_PNL','FEE','ADJUSTMENT','TRADE_OPEN','TRADE_CLOSE'));
      END IF;
    END $migration$;
    CREATE TABLE IF NOT EXISTS demo_trades (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(), user_id TEXT NOT NULL, symbol TEXT NOT NULL,
      side TEXT NOT NULL CHECK (side IN ('LONG','SHORT')),
      state TEXT NOT NULL DEFAULT 'OPEN' CHECK (state IN ('OPEN','CLOSED')),
      entry_price NUMERIC(24,10) NOT NULL, exit_price NUMERIC(24,10),
      quantity NUMERIC(24,10) NOT NULL, remaining_quantity NUMERIC(24,10) NOT NULL,
      leverage NUMERIC(10,4) NOT NULL, initial_margin NUMERIC(24,10) NOT NULL,
      remaining_margin NUMERIC(24,10) NOT NULL, entry_fee NUMERIC(24,10) NOT NULL DEFAULT 0,
      exit_fees NUMERIC(24,10) NOT NULL DEFAULT 0, realized_pnl NUMERIC(24,10) NOT NULL DEFAULT 0,
      stop_loss NUMERIC(24,10), take_profit NUMERIC(24,10),
      price_source TEXT NOT NULL DEFAULT 'MANUAL', opened_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      closed_at TIMESTAMPTZ, updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);
}

type Context = { params: Promise<{ id: string }> };
export async function PATCH(req: NextRequest, context: Context) {
  const rate = consumeRateLimit(req, 'dro-demo-trade-close', 30);
  if (!rate.allowed) return NextResponse.json({ ok: false, error: 'RATE_LIMITED' }, { status: 429 });
  const userId = await getSessionUserId();
  const { id } = await context.params;
  const body = await req.json().catch(() => null);
  const exitPrice = Number(body?.exitPrice);
  const closeQuantityInput = body?.quantity == null || body.quantity === '' ? null : Number(body.quantity);
  const idempotencyKey = String(body?.idempotencyKey || '');
  if (!/^[0-9a-f-]{36}$/i.test(id) || !Number.isFinite(exitPrice) || exitPrice <= 0 ||
      (closeQuantityInput !== null && (!Number.isFinite(closeQuantityInput) || closeQuantityInput <= 0)) ||
      !/^[A-Za-z0-9_-]{8,80}$/.test(idempotencyKey)) {
    return NextResponse.json({ ok: false, error: 'قیمت خروج، حجم بستن یا کلید یکتای درخواست معتبر نیست.' }, { status: 400 });
  }

  const pool = db();
  let client: any;
  try {
    await ensureSchema();
    client = await pool.connect();
    await client.query('BEGIN');
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1), hashtext($2))', [userId, 'dro-demo-wallet']);
    const reference = `demo-close:${id}:${idempotencyKey}`;
    const duplicate = await client.query('SELECT amount,balance_after,description FROM demo_ledger WHERE user_id=$1 AND reference=$2', [userId, reference]);
    if (duplicate.rows[0]) {
      const current = await client.query('SELECT balance FROM demo_accounts WHERE user_id=$1', [userId]);
      const trade = await client.query('SELECT id,state,remaining_quantity,realized_pnl FROM demo_trades WHERE user_id=$1 AND id=$2', [userId, id]);
      await client.query('COMMIT');
      return NextResponse.json({ ok: true, duplicate: true, trade: trade.rows[0] || null,
        wallet: { availableBalance: Number(current.rows[0]?.balance || 0) } });
    }

    const found = await client.query('SELECT * FROM demo_trades WHERE user_id=$1 AND id=$2 FOR UPDATE', [userId, id]);
    const trade = found.rows[0];
    if (!trade || trade.state !== 'OPEN') {
      await client.query('ROLLBACK');
      return NextResponse.json({ ok: false, error: 'معامله باز دمو پیدا نشد یا قبلاً بسته شده است.' }, { status: 404 });
    }
    const remaining = Number(trade.remaining_quantity);
    const requestedCloseQuantity = closeQuantityInput ?? remaining;
    if (requestedCloseQuantity > remaining) {
      await client.query('ROLLBACK');
      return NextResponse.json({ ok: false, error: 'حجم بستن بیشتر از حجم باز معامله است.', remainingQuantity: remaining }, { status: 400 });
    }
    const direction = trade.side === 'LONG' ? 1 : -1;
    const pnl = (exitPrice - Number(trade.entry_price)) * requestedCloseQuantity * direction;
    const exitFee = exitPrice * requestedCloseQuantity * EXIT_FEE_RATE;
    const nextRemaining = Math.max(0, remaining - requestedCloseQuantity);
    const dustThreshold = Math.max(1e-10, Number(trade.quantity) * 1e-9);
    const isClosed = nextRemaining <= dustThreshold;
    // If the remainder is below the close threshold, release all reserved margin;
    // otherwise a tiny residual would remain locked on a CLOSED trade.
    const currentMargin = Number(trade.remaining_margin);
    const releasedMargin = isClosed
      ? currentMargin
      : currentMargin * (requestedCloseQuantity / remaining);
    const walletCredit = releasedMargin + pnl - exitFee;
    const nextMargin = isClosed ? 0 : Math.max(0, currentMargin - releasedMargin);
    const nextRealized = Number(trade.realized_pnl) + pnl;
    const nextExitFees = Number(trade.exit_fees) + exitFee;
    if (![pnl, exitFee, releasedMargin, walletCredit, nextRealized, nextExitFees].every(Number.isFinite)) {
      await client.query('ROLLBACK');
      return NextResponse.json({ ok: false, error: 'مقادیر تسویه از محدوده عددی معتبر خارج شده‌اند.' }, { status: 400 });
    }

    const account = await client.query('SELECT balance FROM demo_accounts WHERE user_id=$1 FOR UPDATE', [userId]);
    if (!account.rows[0]) {
      await client.query('ROLLBACK');
      return NextResponse.json({ ok: false, error: 'حساب دمو پیدا نشد.' }, { status: 409 });
    }
    const updatedAccount = await client.query(
      'UPDATE demo_accounts SET balance=balance+$2,updated_at=NOW() WHERE user_id=$1 RETURNING balance',
      [userId, walletCredit]
    );
    const updatedTrade = await client.query(`
      UPDATE demo_trades SET remaining_quantity=$2,remaining_margin=$3,realized_pnl=$4,
        exit_fees=$5,exit_price=$6,state=$7,closed_at=CASE WHEN $7='CLOSED' THEN NOW() ELSE NULL END,
        updated_at=NOW() WHERE user_id=$1 AND id=$8
      RETURNING id,symbol,side,state,remaining_quantity,realized_pnl,exit_fees,closed_at
    `, [userId, nextRemaining, nextMargin, nextRealized, nextExitFees, exitPrice, isClosed ? 'CLOSED' : 'OPEN', id]);
    await client.query(`
      INSERT INTO demo_ledger(user_id,entry_type,amount,balance_after,reference,description)
      VALUES($1,'TRADE_CLOSE',$2,$3,$4,$5)
    `, [userId, walletCredit, updatedAccount.rows[0].balance, reference,
      `${isClosed ? 'Close' : 'Partial close'} ${trade.side} ${trade.symbol}; realized PnL ${pnl.toFixed(8)}; exit fee ${exitFee.toFixed(8)}`]);
    await client.query('COMMIT');
    return NextResponse.json({
      ok: true, duplicate: false,
      settlement: { closedQuantity: requestedCloseQuantity, releasedMargin, realizedPnl: pnl, exitFee, walletCredit },
      trade: { id: updatedTrade.rows[0].id, symbol: updatedTrade.rows[0].symbol, side: updatedTrade.rows[0].side,
        state: updatedTrade.rows[0].state, remainingQuantity: Number(updatedTrade.rows[0].remaining_quantity),
        cumulativeRealizedPnl: Number(updatedTrade.rows[0].realized_pnl), cumulativeExitFees: Number(updatedTrade.rows[0].exit_fees),
        closedAt: updatedTrade.rows[0].closed_at ? new Date(updatedTrade.rows[0].closed_at).toISOString() : null },
      wallet: { availableBalance: Number(updatedAccount.rows[0].balance) },
      notice: 'قیمت خروج دستی است؛ این تسویه شبیه‌سازی است و اجرای صرافی نیست.'
    });
  } catch (error) {
    if (client) await client.query('ROLLBACK').catch(() => undefined);
    return NextResponse.json({ ok: false, error: error instanceof Error ? error.message : 'Could not close demo trade' }, { status: 500 });
  } finally {
    client?.release();
  }
}
