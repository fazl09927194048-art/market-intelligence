import { consumeRateLimit } from '@/lib/request-guard';
import { NextRequest, NextResponse } from 'next/server';
export const dynamic = 'force-dynamic';
export async function GET(request: NextRequest) {
  const rate=consumeRateLimit(request,'market-klines',120);
  if(!rate.allowed)return NextResponse.json({error:'Too many requests. Please retry shortly.'},{status:429,headers:{'Retry-After':String(rate.retryAfter),'Cache-Control':'no-store'}});

  const rawSymbol = (request.nextUrl.searchParams.get('symbol') || 'BTCUSDT').toUpperCase();
  const symbol = /^[A-Z0-9]{2,20}$/.test(rawSymbol) ? rawSymbol : 'BTCUSDT';
  const rawInterval = request.nextUrl.searchParams.get('interval') || '15m';
  const allowedIntervals = new Set(['1m','3m','5m','15m','30m','1h','2h','4h','6h','8h','12h','1d','3d','1w','1M']);
  const interval = allowedIntervals.has(rawInterval) ? rawInterval : '15m';
  const parsedLimit = Number(request.nextUrl.searchParams.get('limit') || 200);
  const limit = Math.min(500, Math.max(50, Number.isFinite(parsedLimit) ? Math.floor(parsedLimit) : 200));
  const controller = new AbortController(); const timer = setTimeout(() => controller.abort(), 3500);
  try {
    const r = await fetch(`https://fapi.binance.com/fapi/v1/klines?symbol=${encodeURIComponent(symbol)}&interval=${encodeURIComponent(interval)}&limit=${limit}`, { signal: controller.signal, cache: 'no-store' });
    if (!r.ok) throw new Error(`Klines ${r.status}`);
    const rows = await r.json() as unknown[][];
    const candles = rows.map(x => ({ time:Number(x[0]), open:Number(x[1]), high:Number(x[2]), low:Number(x[3]), close:Number(x[4]), volume:Number(x[5]), closeTime:Number(x[6]), quoteVolume:Number(x[7]), trades:Number(x[8]), takerBuyBaseVolume:Number(x[9]), takerBuyQuoteVolume:Number(x[10]) }));
    const buyVolume = candles.reduce((s,c) => s + c.takerBuyQuoteVolume, 0);
    const totalVolume = candles.reduce((s,c) => s + c.quoteVolume, 0);
    return NextResponse.json({ symbol, interval, candles, volume: totalVolume, buyVolume, sellVolume: Math.max(0,totalVolume-buyVolume), source:'Binance USD-M Futures', marketType:'FUTURES', fetchedAt:new Date().toISOString() }, {headers:{'Cache-Control':'no-store'}});
  } catch(e) { return NextResponse.json({error:e instanceof Error?e.message:'Candles unavailable'},{status:503}); }
  finally { clearTimeout(timer); }
}
