import { NextRequest, NextResponse } from 'next/server';
import { consumeRateLimit } from '@/lib/request-guard';
import { getSessionUserId } from '@/lib/exchange/session';
import { db, ensureExchangeSchema } from '@/lib/exchange/db';

export const dynamic = 'force-dynamic';

const ENTRY_FEE_RATE = 0.0005;
const MAX_LEVERAGE = 20;
const MAX_NOTIONAL = 10000;

async function ensureDemoTradingSchema() {
  await ensureExchangeSchema();
  await db().query(`
    CREATE TABLE IF NOT EXISTS demo_accounts (
      user_id TEXT PRIMARY KEY,
      currency TEXT NOT NULL DEFAULT 'USD',
      balance NUMERIC(18,8) NOT NULL DEFAULT 0,
      total_funded NUMERIC(18,8) NOT NULL DEFAULT 0,
      next_funding_at TIMESTAMPTZ NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE TABLE IF NOT EXISTS demo_ledger (
      id BIGSERIAL PRIMARY KEY,
      user_id TEXT NOT NULL,
      entry_type TEXT NOT NULL,
      amount NUMERIC(18,8) NOT NULL,
      balance_after NUMERIC(18,8) NOT NULL,
      reference TEXT UNIQUE,
      description TEXT NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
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
    CREATE INDEX IF NOT EXISTS demo_ledger_user_created_idx ON demo_ledger(user_id, created_at DESC);
    CREATE TABLE IF NOT EXISTS demo_trades (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      user_id TEXT NOT NULL,
      symbol TEXT NOT NULL,
      side TEXT NOT NULL CHECK (side IN ('LONG','SHORT')),
      state TEXT NOT NULL DEFAULT 'OPEN' CHECK (state IN ('OPEN','CLOSED')),
      entry_price NUMERIC(24,10) NOT NULL,
      exit_price NUMERIC(24,10),
      quantity NUMERIC(24,10) NOT NULL,
      remaining_quantity NUMERIC(24,10) NOT NULL,
      leverage NUMERIC(10,4) NOT NULL,
      initial_margin NUMERIC(24,10) NOT NULL,
      remaining_margin NUMERIC(24,10) NOT NULL,
      entry_fee NUMERIC(24,10) NOT NULL DEFAULT 0,
      exit_fees NUMERIC(24,10) NOT NULL DEFAULT 0,
      realized_pnl NUMERIC(24,10) NOT NULL DEFAULT 0,
      stop_loss NUMERIC(24,10),
      take_profit NUMERIC(24,10),
      price_source TEXT NOT NULL DEFAULT 'MANUAL',
      opened_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      closed_at TIMESTAMPTZ,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS demo_trades_user_opened_idx ON demo_trades(user_id, opened_at DESC);
    CREATE INDEX IF NOT EXISTS demo_trades_user_state_idx ON demo_trades(user_id, state);
  `);
}

function positive(value: unknown): number | null {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : null;
}

export async function GET(req: NextRequest) {
  const rate = consumeRateLimit(req, 'dro-demo-trades-read', 90);
  if (!rate.allowed) return NextResponse.json({ ok: false, error: 'RATE_LIMITED' }, { status: 429 });
  try {
    await ensureDemoTradingSchema();
    const userId = await getSessionUserId();
    const result = await db().query(
      `SELECT id, symbol, side, state, entry_price, exit_price, quantity,
        remaining_quantity, leverage, initial_margin, remaining_margin,
        entry_fee, exit_fees, realized_pnl, stop_loss, take_profit,
        price_source, opened_at, closed_at
       FROM demo_trades WHERE user_id=$1 ORDER BY opened_at DESC LIMIT 100`,
      [userId]
    );
    return NextResponse.json({
      ok: true,
      trades: result.rows.map((r: any) => ({
        id: r.id, symbol: r.symbol, side: r.side, state: r.state,
        entryPrice: Number(r.entry_price), exitPrice: r.exit_price == null ? null : Number(r.exit_price),
        quantity: Number(r.quantity), remainingQuantity: Number(r.remaining_quantity),
        leverage: Number(r.leverage), initialMargin: Number(r.initial_margin),
        remainingMargin: Number(r.remaining_margin), entryFee: Number(r.entry_fee),
        exitFees: Number(r.exit_fees), realizedPnl: Number(r.realized_pnl),
        stopLoss: r.stop_loss == null ? null : Number(r.stop_loss),
        takeProfit: r.take_profit == null ? null : Number(r.take_profit),
        priceSource: r.price_source, openedAt: new Date(r.opened_at).toISOString(),
        closedAt: r.closed_at ? new Date(r.closed_at).toISOString() : null
      }))
    }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    return NextResponse.json({ ok: false, error: error instanceof Error ? error.message : 'Demo trades unavailable' }, { status: 503 });
  }
}

export async function POST(req: NextRequest) {
  const rate = consumeRateLimit(req, 'dro-demo-trades-open', 20);
  if (!rate.allowed) return NextResponse.json({ ok: false, error: 'RATE_LIMITED' }, { status: 429 });
  const userId = await getSessionUserId();
  const body = await req.json().catch(() => null);
  const symbol = String(body?.symbol || '').trim().toUpperCase();
  const side = String(body?.side || '').toUpperCase();
  const price = positive(body?.entryPrice);
  const quantityInputMissing = body?.quantity == null || body.quantity === '';
  let quantity = positive(body?.quantity);
  const leverage = positive(body?.leverage);
  const stopLoss = body?.stopLoss == null || body.stopLoss === '' ? null : positive(body.stopLoss);
  const takeProfit = body?.takeProfit == null || body.takeProfit === '' ? null : positive(body.takeProfit);
  const riskPercent = body?.riskPercent == null ? 1 : Number(body.riskPercent);

  if (!/^[A-Z0-9]{2,30}$/.test(symbol) || !['LONG', 'SHORT'].includes(side) ||
      !price || !leverage || leverage > MAX_LEVERAGE || !stopLoss || (!quantityInputMissing && !quantity) ||
      !Number.isFinite(riskPercent) || riskPercent < 0.1 || riskPercent > 2 ||
      (body?.stopLoss != null && body.stopLoss !== '' && !stopLoss) ||
      (body?.takeProfit != null && body.takeProfit !== '' && !takeProfit)) {
    return NextResponse.json({ ok: false, error: 'پارامترهای معامله معتبر نیستند. حدضرر الزامی است، ریسک باید بین ۰٫۱ تا ۲ درصد باشد و اهرم حداکثر ۲۰ است.' }, { status: 400 });
  }
  if (side === 'LONG' && ((stopLoss && stopLoss >= price) || (takeProfit && takeProfit <= price)) ||
      side === 'SHORT' && ((stopLoss && stopLoss <= price) || (takeProfit && takeProfit >= price))) {
    return NextResponse.json({ ok: false, error: 'جایگاه حدضرر یا حدسود با جهت معامله سازگار نیست.' }, { status: 400 });
  }

  const pool = db();
  let client: any;
  try {
    await ensureDemoTradingSchema();
    client = await pool.connect();
    await client.query('BEGIN');
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1), hashtext($2))', [userId, 'dro-demo-wallet']);
    await client.query(`INSERT INTO demo_accounts(user_id,balance,total_funded,next_funding_at)
      VALUES($1,1000,1000,NOW()+INTERVAL '7 days') ON CONFLICT(user_id) DO NOTHING`, [userId]);
    await client.query(`INSERT INTO demo_ledger(user_id,entry_type,amount,balance_after,reference,description)
      VALUES($1,'WEEKLY_FUNDING',1000,1000,$2,'Initial demo account funding')
      ON CONFLICT(reference) DO NOTHING`, [userId, `initial:${userId}`]);
    const accountResult = await client.query('SELECT balance FROM demo_accounts WHERE user_id=$1 FOR UPDATE', [userId]);
    const balance = Number(accountResult.rows[0]?.balance || 0);
    const riskBudget = balance * riskPercent / 100;
    const riskPerUnit = Math.abs(price - stopLoss!) + (price * ENTRY_FEE_RATE) + (stopLoss! * ENTRY_FEE_RATE);
    const marginPerUnit = price / leverage + price * ENTRY_FEE_RATE;
    const qtyByRisk = riskPerUnit > 0 ? riskBudget / riskPerUnit : 0;
    const qtyByMargin = marginPerUnit > 0 ? balance / marginPerUnit : 0;
    const qtyByNotional = MAX_NOTIONAL / price;
    const autoSized = quantityInputMissing;
    if (autoSized) quantity = Math.min(qtyByRisk, qtyByMargin, qtyByNotional);
    if (!quantity || !Number.isFinite(quantity) || quantity <= 0) {
      await client.query('ROLLBACK');
      return NextResponse.json({ ok: false, error: 'با موجودی و سقف ریسک فعلی، حجم ورود معتبری قابل محاسبه نیست.' }, { status: 409 });
    }
    const notional = price * quantity;
    const margin = notional / leverage;
    const entryFee = notional * ENTRY_FEE_RATE;
    if (!Number.isFinite(notional) || notional <= 0 || notional > MAX_NOTIONAL + 1e-8) {
      await client.query('ROLLBACK');
      return NextResponse.json({ ok: false, error: 'ارزش اسمی معامله باید حداکثر ۱۰٬۰۰۰ دلار باشد.' }, { status: 400 });
    }
    const grossStopRisk = Math.abs(price - stopLoss!) * quantity;
    const estimatedExitFee = stopLoss! * quantity * ENTRY_FEE_RATE;
    const totalStopRisk = grossStopRisk + entryFee + estimatedExitFee;
    if (!Number.isFinite(totalStopRisk) || totalStopRisk > riskBudget + 1e-8) {
      await client.query('ROLLBACK');
      return NextResponse.json({ ok: false, error: 'ریسک این معامله از سقف مجاز حساب بیشتر است. حجم را کم کن یا حدضرر نزدیک‌تری تعیین کن.', risk: totalStopRisk, riskBudget, riskPercent }, { status: 409 });
    }
    if (balance < margin + entryFee) {
      await client.query('ROLLBACK');
      return NextResponse.json({ ok: false, error: 'موجودی آزاد دمو برای مارجین و کارمزد ورود کافی نیست.', required: margin + entryFee, available: balance }, { status: 409 });
    }
    const inserted = await client.query(`
      INSERT INTO demo_trades(user_id,symbol,side,entry_price,quantity,remaining_quantity,leverage,
        initial_margin,remaining_margin,entry_fee,stop_loss,take_profit,price_source)
      VALUES($1,$2,$3,$4,$5,$5,$6,$7,$7,$8,$9,$10,'MANUAL') RETURNING id,opened_at
    `, [userId, symbol, side, price, quantity, leverage, margin, entryFee, stopLoss, takeProfit]);
    const updated = await client.query('UPDATE demo_accounts SET balance=balance-$2,updated_at=NOW() WHERE user_id=$1 RETURNING balance', [userId, margin + entryFee]);
    await client.query(`INSERT INTO demo_ledger(user_id,entry_type,amount,balance_after,reference,description)
      VALUES($1,'TRADE_OPEN',$2,$3,$4,$5)`,
      [userId, -(margin + entryFee), updated.rows[0].balance, `demo-open:${inserted.rows[0].id}`, `Open ${side} ${symbol}; margin reserved and entry fee charged`]);
    await client.query('COMMIT');
    return NextResponse.json({
      ok: true, trade: { id: inserted.rows[0].id, symbol, side, state: 'OPEN', entryPrice: price,
        quantity, leverage, notional, margin, entryFee, stopLoss, takeProfit,
        risk: totalStopRisk, riskBudget, riskPercent, estimatedExitFee, autoSized,
        sizing: { qtyByRisk, qtyByMargin, qtyByNotional, selectedQuantity: quantity, riskPerUnit, marginPerUnit },
        priceSource: 'MANUAL', openedAt: new Date(inserted.rows[0].opened_at).toISOString() },
      wallet: { availableBalance: Number(updated.rows[0].balance) },
      notice: 'قیمت ورود دستی است و قیمت زنده بازار محسوب نمی‌شود.'
    }, { status: 201 });
  } catch (error) {
    if (client) await client.query('ROLLBACK').catch(() => undefined);
    return NextResponse.json({ ok: false, error: error instanceof Error ? error.message : 'Could not open demo trade' }, { status: 500 });
  } finally {
    client?.release();
  }
}
