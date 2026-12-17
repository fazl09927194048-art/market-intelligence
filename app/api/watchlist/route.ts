import { NextRequest, NextResponse } from 'next/server';
import { consumeRateLimit, tooLarge } from '@/lib/request-guard';
import { addUserCustomMarketSymbol, getUserCustomMarketSymbols, removeUserCustomMarketSymbol } from '@/lib/shared-watchlist';
import { clearMarketServiceCache } from '@/lib/market-provider';
import { getCurrentUser } from '@/lib/auth';
import { isSameOriginRequest } from '@/lib/origin-guard';

export const dynamic = 'force-dynamic';

function mutationRequestError(request: NextRequest): NextResponse | null {
  if (!isSameOriginRequest(request)) return NextResponse.json({ ok: false, error: 'Cross-origin watchlist changes are not allowed.' }, { status: 403, headers: { 'Cache-Control': 'no-store' } });
  if (!request.headers.get('content-type')?.toLowerCase().includes('application/json')) return NextResponse.json({ ok: false, error: 'Content-Type must be application/json.' }, { status: 415, headers: { 'Cache-Control': 'no-store' } });
  if (tooLarge(request, 1024)) return NextResponse.json({ ok: false, error: 'Request body is too large.' }, { status: 413, headers: { 'Cache-Control': 'no-store' } });
  return null;
}

async function currentUser(request: NextRequest) {
  return getCurrentUser(request.headers.get('cookie'));
}

export async function GET(request: NextRequest) {
  const user = await currentUser(request);
  if (!user) return NextResponse.json({ ok: false, error: 'AUTH_REQUIRED' }, { status: 401, headers: { 'Cache-Control': 'no-store' } });
  try {
    const symbols = await getUserCustomMarketSymbols(user.id);
    return NextResponse.json({ ok: true, symbols, storage: 'account-database' }, { headers: { 'Cache-Control': 'no-store' } });
  } catch {
    return NextResponse.json({ ok: false, symbols: [], error: 'Account watchlist is temporarily unavailable.' }, { status: 503, headers: { 'Cache-Control': 'no-store' } });
  }
}

export async function POST(request: NextRequest) {
  const user = await currentUser(request);
  if (!user) return NextResponse.json({ ok: false, error: 'AUTH_REQUIRED' }, { status: 401, headers: { 'Cache-Control': 'no-store' } });
  const requestError = mutationRequestError(request);
  if (requestError) return requestError;
  const limit = consumeRateLimit(request, 'account-watchlist-write', 5);
  if (!limit.allowed) return NextResponse.json({ ok: false, error: 'Too many watchlist changes. Try again shortly.' }, { status: 429, headers: { 'Retry-After': String(limit.retryAfter), 'Cache-Control': 'no-store' } });
  try {
    const body = await request.json();
    const raw = typeof body?.symbol === 'string' ? body.symbol.trim().toUpperCase() : '';
    const symbol = raw.endsWith('USDT') ? raw.slice(0, -4) : raw;
    if (!/^[A-Z0-9]{2,15}$/.test(symbol)) return NextResponse.json({ ok: false, error: 'Enter a valid base symbol, e.g. BTC, ETH, or SUI.' }, { status: 400 });
    const symbols = await addUserCustomMarketSymbol(user.id, symbol);
    clearMarketServiceCache();
    return NextResponse.json({ ok: true, symbol, symbols, message: 'Saved to your account watchlist.' }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    const detail = error instanceof Error ? error.message : '';
    const isFull = detail.includes('watchlist is full');
    const message = isFull ? detail : 'Could not save your account watchlist. Check database connectivity.';
    return NextResponse.json({ ok: false, error: message }, { status: isFull ? 409 : 503, headers: { 'Cache-Control': 'no-store' } });
  }
}

export async function DELETE(request: NextRequest) {
  const user = await currentUser(request);
  if (!user) return NextResponse.json({ ok: false, error: 'AUTH_REQUIRED' }, { status: 401, headers: { 'Cache-Control': 'no-store' } });
  const requestError = mutationRequestError(request);
  if (requestError) return requestError;
  const limit = consumeRateLimit(request, 'account-watchlist-write', 5);
  if (!limit.allowed) return NextResponse.json({ ok: false, error: 'Too many watchlist changes. Try again shortly.' }, { status: 429, headers: { 'Retry-After': String(limit.retryAfter), 'Cache-Control': 'no-store' } });
  try {
    const body = await request.json();
    const symbol = typeof body?.symbol === 'string' ? body.symbol.trim().toUpperCase().replace(/USDT$/, '') : '';
    if (!/^[A-Z0-9]{2,15}$/.test(symbol)) return NextResponse.json({ ok: false, error: 'Invalid ticker symbol.' }, { status: 400 });
    const symbols = await removeUserCustomMarketSymbol(user.id, symbol);
    clearMarketServiceCache();
    return NextResponse.json({ ok: true, symbols, removed: symbol }, { headers: { 'Cache-Control': 'no-store' } });
  } catch {
    return NextResponse.json({ ok: false, error: 'Could not update your account watchlist. Check database connectivity.' }, { status: 503, headers: { 'Cache-Control': 'no-store' } });
  }
}
