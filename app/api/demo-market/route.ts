import { NextRequest, NextResponse } from 'next/server';
import { consumeRateLimit } from '@/lib/request-guard';
import { getSessionUserId } from '@/lib/exchange/session';

export const dynamic = 'force-dynamic';
const BASE = 'https://fapi.binance.com/fapi/v1/ticker/price';
const SYMBOL_RE = /^[A-Z0-9]{2,20}$/;

export async function GET(req: NextRequest) {
  const rate = consumeRateLimit(req, 'dro-demo-market-price', 60);
  if (!rate.allowed) return NextResponse.json({ ok: false, error: 'RATE_LIMITED' }, { status: 429 });
  try {
    await getSessionUserId();
    const raw = (req.nextUrl.searchParams.get('symbols') || 'BTCUSDT').toUpperCase();
    const symbols = [...new Set(raw.split(',').map(s => s.trim()).filter(Boolean))].slice(0, 10);
    if (!symbols.length || symbols.some(s => !SYMBOL_RE.test(s))) {
      return NextResponse.json({ ok: false, error: 'نماد بازار معتبر نیست.' }, { status: 400 });
    }
    const results = await Promise.all(symbols.map(async symbol => {
      try {
        const response = await fetch(`${BASE}?symbol=${encodeURIComponent(symbol)}`, {
          cache: 'no-store',
          signal: AbortSignal.timeout(4500),
          headers: { Accept: 'application/json' }
        });
        if (!response.ok) return { symbol, price: null, status: 'UNAVAILABLE' };
        const data = await response.json();
        const price = Number(data?.price);
        return Number.isFinite(price) && price > 0
          ? { symbol, price, status: 'LIVE' }
          : { symbol, price: null, status: 'INVALID_RESPONSE' };
      } catch {
        return { symbol, price: null, status: 'UNAVAILABLE' };
      }
    }));
    return NextResponse.json({
      ok: true, source: 'BINANCE_USDT_PERPETUAL_PUBLIC_TICKER',
      marketType: 'USDT-M PERPETUAL', fetchedAt: new Date().toISOString(),
      prices: results
    }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    return NextResponse.json({ ok: false, error: error instanceof Error ? error.message : 'Market price unavailable' }, { status: 503 });
  }
}
