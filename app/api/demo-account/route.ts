import { NextRequest, NextResponse } from 'next/server';
import { consumeRateLimit } from '@/lib/request-guard';
import { getSessionUserId } from '@/lib/exchange/session';
import { db, ensureExchangeSchema } from '@/lib/exchange/db';

export const dynamic = 'force-dynamic';

const WEEK_MS = 7 * 24 * 60 * 60 * 1000;
const WEEKLY_CREDIT = 1000;

async function ensureDemoSchema() {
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
      entry_type TEXT NOT NULL CHECK (entry_type IN ('WEEKLY_FUNDING','REALIZED_PNL','FEE','ADJUSTMENT')),
      amount NUMERIC(18,8) NOT NULL,
      balance_after NUMERIC(18,8) NOT NULL,
      reference TEXT UNIQUE,
      description TEXT NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS demo_ledger_user_created_idx ON demo_ledger(user_id, created_at DESC);
  `);
}

async function settleWeeklyFunding(userId: string) {
  const pool = db();
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1), hashtext($2))', [userId, 'dro-demo-wallet']);
    await client.query(`
      INSERT INTO demo_accounts(user_id, balance, total_funded, next_funding_at)
      VALUES($1, $2, $2, NOW() + INTERVAL '7 days')
      ON CONFLICT(user_id) DO NOTHING
    `, [userId, WEEKLY_CREDIT]);
    const accountResult = await client.query('SELECT * FROM demo_accounts WHERE user_id=$1 FOR UPDATE', [userId]);
    let account = accountResult.rows[0];
    await client.query(`
      INSERT INTO demo_ledger(user_id, entry_type, amount, balance_after, reference, description)
      VALUES($1,'WEEKLY_FUNDING',$2,$2,$3,'Initial demo account funding')
      ON CONFLICT(reference) DO NOTHING
    `, [userId, WEEKLY_CREDIT, `initial:${userId}`]);
    let nextAt = new Date(account.next_funding_at).getTime();
    const now = Date.now();
    let credits = 0;
    while (nextAt <= now && credits < 520) {
      credits += 1;
      nextAt += WEEK_MS;
    }
    if (credits > 0) {
      const amount = credits * WEEKLY_CREDIT;
      const updated = await client.query(`
        UPDATE demo_accounts SET balance=balance+$2, total_funded=total_funded+$2,
          next_funding_at=$3, updated_at=NOW()
        WHERE user_id=$1 RETURNING *
      `, [userId, amount, new Date(nextAt)]);
      account = updated.rows[0];
      await client.query(`
        INSERT INTO demo_ledger(user_id, entry_type, amount, balance_after, reference, description)
        VALUES($1,'WEEKLY_FUNDING',$2,$3,$4,$5)
        ON CONFLICT(reference) DO NOTHING
      `, [userId, amount, account.balance, `weekly:${userId}:${new Date(nextAt - WEEK_MS).toISOString()}`, credits === 1 ? 'Weekly virtual funding' : `Catch-up funding: ${credits} missed weekly credits`]);
    } else {
      await client.query('UPDATE demo_accounts SET updated_at=NOW() WHERE user_id=$1', [userId]);
    }
    const ledger = await client.query(
      'SELECT id, entry_type, amount, balance_after, description, created_at FROM demo_ledger WHERE user_id=$1 ORDER BY created_at DESC LIMIT 50',
      [userId]
    );
    await client.query('COMMIT');
    return { account, ledger: ledger.rows };
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

export async function GET(req: NextRequest) {
  const rate = consumeRateLimit(req, 'dro-demo-wallet', 60);
  if (!rate.allowed) return NextResponse.json({ ok: false, error: 'RATE_LIMITED' }, { status: 429 });
  try {
    await ensureDemoSchema();
    const userId = await getSessionUserId();
    const result = await settleWeeklyFunding(userId);
    return NextResponse.json({
      ok: true,
      account: {
        currency: result.account.currency,
        balance: Number(result.account.balance),
        totalFunded: Number(result.account.total_funded),
        nextFundingAt: new Date(result.account.next_funding_at).toISOString(),
        weeklyFunding: WEEKLY_CREDIT,
        fundingIntervalDays: 7,
        mode: 'DEMO'
      },
      ledger: result.ledger.map((row: any) => ({
        id: String(row.id), type: row.entry_type, amount: Number(row.amount),
        balanceAfter: Number(row.balance_after), description: row.description,
        createdAt: new Date(row.created_at).toISOString()
      }))
    }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    return NextResponse.json({ ok: false, error: error instanceof Error ? error.message : 'Demo wallet unavailable' }, { status: 503 });
  }
}
