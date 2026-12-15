import { consumeRateLimit } from '@/lib/request-guard';
import { NextRequest, NextResponse } from 'next/server';

export const dynamic = 'force-dynamic';
const TIMEOUT_MS = 2500;

export async function GET(request: NextRequest) {
  const rate=consumeRateLimit(request,'market-orderbook',120);
  if(!rate.allowed)return NextResponse.json({error:'Too many requests. Please retry shortly.'},{status:429,headers:{'Retry-After':String(rate.retryAfter),'Cache-Control':'no-store'}});

  const rawSymbol = (request.nextUrl.searchParams.get('symbol') || 'BTCUSDT').toUpperCase();
  const symbol = /^[A-Z0-9]{2,20}$/.test(rawSymbol) ? rawSymbol : 'BTCUSDT';
  const parsedLimit = Number(request.nextUrl.searchParams.get('limit') || 50);
  const limit = Math.min(100, Math.max(20, Number.isFinite(parsedLimit) ? Math.floor(parsedLimit) : 50));
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const started = performance.now();
    const response = await fetch(`https://fapi.binance.com/fapi/v1/depth?symbol=${encodeURIComponent(symbol)}&limit=${limit}`, { signal: controller.signal, cache: 'no-store', headers: { accept: 'application/json' } });
    if (!response.ok) throw new Error(`Order book ${response.status}`);
    const book = await response.json() as { lastUpdateId?: number; bids?: string[][]; asks?: string[][] };
    const bids = (book.bids || []).map(([price, quantity]) => ({ price: Number(price), quantity: Number(quantity), value: Number(price) * Number(quantity) }));
    const asks = (book.asks || []).map(([price, quantity]) => ({ price: Number(price), quantity: Number(quantity), value: Number(price) * Number(quantity) }));
    const buyValue = bids.reduce((sum, x) => sum + x.value, 0);
    const sellValue = asks.reduce((sum, x) => sum + x.value, 0);
    const total = buyValue + sellValue;
    const buyPct = total ? buyValue / total * 100 : 0;
    const imbalanceNotional = buyValue - sellValue;
    const imbalance = total ? imbalanceNotional / total * 100 : null;
    return NextResponse.json({ symbol, bids, asks, buyValue, sellValue, buyPct, sellPct: 100 - buyPct, imbalance, imbalanceNotional, lastUpdateId: book.lastUpdateId, latencyMs: Math.round(performance.now() - started), source: 'Binance USD-M Futures', marketType: 'FUTURES', fetchedAt: new Date().toISOString() }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : 'Order book unavailable' }, { status: 503 });
  } finally { clearTimeout(timer); }
}
