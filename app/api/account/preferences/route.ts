import { NextResponse } from 'next/server';
import { getCurrentUser } from '@/lib/auth';
import { db } from '@/lib/exchange/db';
import { isSameOriginRequest } from '@/lib/origin-guard';
import { consumeRateLimit, readBoundedJsonBody } from '@/lib/request-guard';

export const dynamic = 'force-dynamic';

async function ensurePreferencesSchema() {
  await db().query(`
    CREATE TABLE IF NOT EXISTS user_preferences (
      user_id UUID PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      preferences JSONB NOT NULL DEFAULT '{}'::jsonb,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
}

function sanitizePreferences(input: Record<string, unknown>) {
  const result: Record<string, unknown> = {};
  const booleans = ['autoRefresh','compact','showNews','showRealtime','sound','notifications','reducedMotion'];
  for (const key of booleans) if (typeof input[key] === 'boolean') result[key] = input[key];
  if (input.language === 'FA' || input.language === 'EN') result.language = input.language;
  if (input.theme === 'dark' || input.theme === 'system') result.theme = input.theme;
  if (['intelligence','markets','news','watchlist','ai'].includes(String(input.defaultSection))) result.defaultSection = input.defaultSection;
  if (['5m','15m','1h','4h','1d'].includes(String(input.interval))) result.interval = input.interval;
  if (typeof input.symbol === 'string' && /^[A-Z0-9]{2,20}$/.test(input.symbol)) result.symbol = input.symbol;
  return result;
}

export async function GET(request: Request) {
  try {
    const user = await getCurrentUser(request.headers.get('cookie'));
    if (!user) return NextResponse.json({ ok: false, error: 'AUTH_REQUIRED' }, { status: 401, headers: { 'Cache-Control': 'no-store' } });
    await ensurePreferencesSchema();
    const { rows } = await db().query('SELECT preferences, updated_at FROM user_preferences WHERE user_id=$1 LIMIT 1', [user.id]);
    return NextResponse.json({ ok: true, preferences: rows[0]?.preferences || {}, updatedAt: rows[0]?.updated_at || null }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    return NextResponse.json({ ok: false, error: error instanceof Error ? error.message : 'PREFERENCES_UNAVAILABLE' }, { status: 503, headers: { 'Cache-Control': 'no-store' } });
  }
}

export async function PUT(request: Request) {
  if (!isSameOriginRequest(request)) return NextResponse.json({ ok: false, error: 'CROSS_ORIGIN_BLOCKED' }, { status: 403, headers: { 'Cache-Control': 'no-store' } });
  const rate = consumeRateLimit(request, 'account-preferences', 60);
  if (!rate.allowed) return NextResponse.json({ ok: false, error: 'RATE_LIMITED' }, { status: 429, headers: { 'Retry-After': String(rate.retryAfter), 'Cache-Control': 'no-store' } });
  try {
    const user = await getCurrentUser(request.headers.get('cookie'));
    if (!user) return NextResponse.json({ ok: false, error: 'AUTH_REQUIRED' }, { status: 401, headers: { 'Cache-Control': 'no-store' } });
    const parsed = await readBoundedJsonBody<Record<string, unknown>>(request, 16_384);
    if (!parsed.ok) return NextResponse.json({ ok: false, error: parsed.error }, { status: parsed.status });
    const preferences = sanitizePreferences(parsed.value);
    await ensurePreferencesSchema();
    const { rows } = await db().query(
      `INSERT INTO user_preferences(user_id, preferences, updated_at)
       VALUES($1,$2::jsonb,NOW())
       ON CONFLICT(user_id) DO UPDATE SET preferences=user_preferences.preferences || EXCLUDED.preferences, updated_at=NOW()
       RETURNING preferences, updated_at`,
      [user.id, JSON.stringify(preferences)]
    );
    return NextResponse.json({ ok: true, preferences: rows[0].preferences, updatedAt: rows[0].updated_at }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    return NextResponse.json({ ok: false, error: error instanceof Error ? error.message : 'PREFERENCES_SAVE_FAILED' }, { status: 503, headers: { 'Cache-Control': 'no-store' } });
  }
}
