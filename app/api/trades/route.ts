import { consumeRateLimit } from '@/lib/request-guard';
import { NextResponse } from 'next/server';

export const dynamic = 'force-dynamic';

type RawTrade = { a?: number; p?: string; q?: string; T?: number; m?: boolean };

async function load(url: string, signal: AbortSignal) {
  const response = await fetch(url, { signal, cache: 'no-store', headers: { accept: 'application/json' } });
  if (!response.ok) throw new Error('Binance Futures ' + response.status);
  const rows = await response.json();
  if (!Array.isArray(rows)) throw new Error('Invalid Binance Futures trade response');
  return rows as RawTrade[];
}

export async function GET(request: Request) {
  const rate=consumeRateLimit(request,'market-trades',120);
  if(!rate.allowed)return NextResponse.json({error:'Too many requests. Please retry shortly.'},{status:429,headers:{'Retry-After':String(rate.retryAfter),'Cache-Control':'no-store'}});

  const url = new URL(request.url);
  const raw = (url.searchParams.get('symbol') || 'BTCUSDT').toUpperCase();
  const symbol = /^[A-Z0-9]{2,20}$/.test(raw) ? raw : 'BTCUSDT';
  const parsed = Number(url.searchParams.get('limit') || 100);
  const limit = Math.min(1000, Math.max(20, Number.isFinite(parsed) ? Math.floor(parsed) : 100));
  const started = Date.now();

  try {
    const rows = await load(
      `https://fapi.binance.com/fapi/v1/aggTrades?symbol=${encodeURIComponent(symbol)}&limit=${limit}`,
      AbortSignal.timeout(2500),
    );
    const trades = rows.map(row => {
      const price = Number(row.p), qty = Number(row.q);
      return { price, qty, value: price * qty, time: Number(row.T), id: Number(row.a), side: row.m ? 'SELL' : 'BUY' };
    }).filter(row => Number.isFinite(row.price) && row.price > 0 &&
      Number.isFinite(row.qty) && row.qty > 0 && Number.isFinite(row.time));

    const buy = trades.filter(row => row.side === 'BUY');
    const sell = trades.filter(row => row.side === 'SELL');
    const buyVolume = buy.reduce((sum, row) => sum + row.value, 0);
    const sellVolume = sell.reduce((sum, row) => sum + row.value, 0);
    const totalVolume = buyVolume + sellVolume;

    return NextResponse.json({
      symbol, marketType: 'FUTURES', trades,
      buyCount: buy.length, sellCount: sell.length,
      buyVolume, sellVolume, totalVolume,
      buyPct: totalVolume ? buyVolume / totalVolume * 100 : null,
      sellPct: totalVolume ? sellVolume / totalVolume * 100 : null,
      source: 'Binance USD-M Futures aggTrades',
      fetchedAt: new Date().toISOString(),
      latencyMs: Date.now() - started,
    }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    return NextResponse.json({
      error: error instanceof Error ? error.message : 'Futures trade feed unavailable',
      symbol, marketType: 'FUTURES', source: 'Binance USD-M Futures',
      dataValid: false, latencyMs: Date.now() - started,
    }, { status: 502, headers: { 'Cache-Control': 'no-store' } });
  }
}
