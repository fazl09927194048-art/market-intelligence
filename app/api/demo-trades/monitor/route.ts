import { NextRequest, NextResponse } from 'next/server';
import { timingSafeEqual } from 'node:crypto';
import { consumeRateLimit } from '@/lib/request-guard';
import { getSessionUserId } from '@/lib/exchange/session';
import { db, ensureExchangeSchema } from '@/lib/exchange/db';

export const dynamic = 'force-dynamic';
const EXIT_FEE_RATE = 0.0005;
const BASE = 'https://fapi.binance.com/fapi/v1/ticker/price';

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

export async function POST(req: NextRequest) {
  const rate = consumeRateLimit(req, 'dro-demo-auto-protection', 30);
  if (!rate.allowed) return NextResponse.json({ ok: false, error: 'RATE_LIMITED' }, { status: 429 });
  const configuredSecret = process.env.DRO_DEMO_MONITOR_SECRET || '';
  const supplied = req.headers.get('authorization') || '';
  const expected = configuredSecret ? `Bearer ${configuredSecret}` : '';
  const isServiceCall = Boolean(configuredSecret && supplied.length === expected.length &&
    timingSafeEqual(Buffer.from(supplied), Buffer.from(expected)));
  if (!isServiceCall && !await getSessionUserId()) {
    return NextResponse.json({ ok: false, error: 'UNAUTHORIZED' }, { status: 401 });
  }
  const sessionUserId = isServiceCall ? null : await getSessionUserId();
  const pool = db();
  let client: any;
  try {
    await ensureSchema();
    const open = await pool.query(
      `SELECT id,user_id,symbol,side,entry_price,remaining_quantity,remaining_margin,stop_loss,take_profit
       FROM demo_trades WHERE state='OPEN'
       AND (stop_loss IS NOT NULL OR take_profit IS NOT NULL)
       AND ($1::text IS NULL OR user_id=$1)
       ORDER BY opened_at ASC LIMIT 500`,
      [sessionUserId]
    );
    if (!open.rows.length) return NextResponse.json({ ok: true, checked: 0, triggered: [], serviceMode: isServiceCall });
    const symbols = [...new Set(open.rows.map((r: any) => String(r.symbol)))];
    const quotes = new Map<string, number>();
    await Promise.all(symbols.map(async symbol => {
      try {
        const response = await fetch(`${BASE}?symbol=${encodeURIComponent(symbol)}`, {
          cache: 'no-store', signal: AbortSignal.timeout(4500)
        });
        if (!response.ok) return;
        const json = await response.json();
        const price = Number(json?.price);
        if (Number.isFinite(price) && price > 0) quotes.set(symbol, price);
      } catch { /* Missing quote means no automated action. */ }
    }));

    const triggered: any[] = [];
    for (const candidate of open.rows) {
      const price = quotes.get(String(candidate.symbol));
      if (!price) continue;
      const side = String(candidate.side);
      const stop = candidate.stop_loss == null ? null : Number(candidate.stop_loss);
      const target = candidate.take_profit == null ? null : Number(candidate.take_profit);
      const reason = side === 'LONG'
        ? (stop !== null && price <= stop ? 'STOP_LOSS' : target !== null && price >= target ? 'TAKE_PROFIT' : null)
        : (stop !== null && price >= stop ? 'STOP_LOSS' : target !== null && price <= target ? 'TAKE_PROFIT' : null);
      if (!reason) continue;

      const userId = String(candidate.user_id);
      client = await pool.connect();
      try {
        await client.query('BEGIN');
        await client.query('SELECT pg_advisory_xact_lock(hashtext($1), hashtext($2))', [userId, 'dro-demo-wallet']);
        const locked = await client.query('SELECT * FROM demo_trades WHERE user_id=$1 AND id=$2 FOR UPDATE', [userId, candidate.id]);
        const trade = locked.rows[0];
        if (!trade || trade.state !== 'OPEN') { await client.query('ROLLBACK'); continue; }
        const ref = `demo-auto-exit:${trade.id}`;
        const prior = await client.query('SELECT id FROM demo_ledger WHERE reference=$1', [ref]);
        if (prior.rows.length) { await client.query('ROLLBACK'); continue; }

        const qty = Number(trade.remaining_quantity);
        const margin = Number(trade.remaining_margin);
        const pnl = (price - Number(trade.entry_price)) * qty * (trade.side === 'LONG' ? 1 : -1);
        const fee = price * qty * EXIT_FEE_RATE;
        // Isolated demo margin: a gap cannot debit more than the reserved margin.
        const walletCredit = Math.max(-margin, margin + pnl - fee);
        const account = await client.query('SELECT balance FROM demo_accounts WHERE user_id=$1 FOR UPDATE', [userId]);
        if (!account.rows[0]) { await client.query('ROLLBACK'); continue; }
        const updatedAccount = await client.query(
          'UPDATE demo_accounts SET balance=balance+$2,updated_at=NOW() WHERE user_id=$1 RETURNING balance',
          [userId, walletCredit]
        );
        await client.query(`
          UPDATE demo_trades SET state='CLOSED',exit_price=$2,remaining_quantity=0,
            remaining_margin=0,realized_pnl=realized_pnl+$3,exit_fees=exit_fees+$4,
            price_source='BINANCE_FUTURES',closed_at=NOW(),updated_at=NOW()
          WHERE user_id=$1 AND id=$5
        `, [userId, price, pnl, fee, trade.id]);
        await client.query(`
          INSERT INTO demo_ledger(user_id,entry_type,amount,balance_after,reference,description)
          VALUES($1,'TRADE_CLOSE',$2,$3,$4,$5)
        `, [userId, walletCredit, updatedAccount.rows[0].balance, ref,
          `Auto ${reason} ${trade.side} ${trade.symbol} at Binance Futures ticker ${price}; PnL ${pnl}; fee ${fee}`]);
        await client.query('COMMIT');
        triggered.push({ id: trade.id, symbol: trade.symbol, side, reason, exitPrice: price, realizedPnl: pnl, exitFee: fee, walletCredit });
      } catch (error) {
        await client.query('ROLLBACK').catch(() => undefined);
        throw error;
      } finally {
        client.release();
        client = null;
      }
    }
    return NextResponse.json({
      ok: true, checked: open.rows.length, quoteCount: quotes.size, triggered,
      source: 'BINANCE_USDT_PERPETUAL_PUBLIC_TICKER',
      serviceMode: isServiceCall,
      notice: 'حدضرر و حدسود با قیمت آخرین معامله عمومی پایش می‌شوند؛ این شبیه‌سازی، تضمین قیمت اجرای سفارش نیست.'
    }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    if (client) { await client.query('ROLLBACK').catch(() => undefined); client.release(); }
    return NextResponse.json({ ok: false, error: error instanceof Error ? error.message : 'Demo protection monitor unavailable' }, { status: 503 });
  }
}
