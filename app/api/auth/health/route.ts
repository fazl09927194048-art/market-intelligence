import { NextResponse } from 'next/server';
import { Pool } from 'pg';
import { consumeRateLimit } from '@/lib/request-guard';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  const rate = consumeRateLimit(request, 'auth-health', 12);
  if (!rate.allowed) {
    return NextResponse.json({ ok: false, database: 'rate_limited' }, {
      status: 429,
      headers: { 'Retry-After': String(rate.retryAfter), 'Cache-Control': 'no-store' },
    });
  }

  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) {
    return NextResponse.json({ ok: false, database: 'missing' }, { status: 503, headers: { 'Cache-Control': 'no-store' } });
  }

  let pool: Pool | null = null;
  try {
    const parsed = new URL(connectionString);
    if (parsed.protocol !== 'postgresql:' && parsed.protocol !== 'postgres:') {
      return NextResponse.json({ ok: false, database: 'invalid_protocol' }, { status: 503, headers: { 'Cache-Control': 'no-store' } });
    }
    pool = new Pool({
      connectionString,
      max: 1,
      connectionTimeoutMillis: 3_000,
      idleTimeoutMillis: 1_000,
      ssl: process.env.DATABASE_SSL === 'false' ? false : { rejectUnauthorized: false },
    });
    await pool.query('SELECT 1');
    return NextResponse.json({ ok: true, database: 'connected' }, { headers: { 'Cache-Control': 'no-store' } });
  } catch {
    return NextResponse.json({ ok: false, database: 'unreachable' }, { status: 503, headers: { 'Cache-Control': 'no-store' } });
  } finally {
    if (pool) await pool.end().catch(() => undefined);
  }
}
