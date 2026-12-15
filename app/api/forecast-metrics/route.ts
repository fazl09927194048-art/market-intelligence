import { NextResponse } from 'next/server';
import { getForecastMetrics } from '@/lib/persistent-memory';
import { consumeRateLimit } from '@/lib/request-guard';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  const rate=consumeRateLimit(request,'forecast-metrics',30);
  if(!rate.allowed)return NextResponse.json({error:'RATE_LIMITED'},{status:429,headers:{'Cache-Control':'no-store','Retry-After':String(rate.retryAfter)}});
  const rawSymbol=new URL(request.url).searchParams.get('symbol')?.trim().toUpperCase()||undefined;
  if(rawSymbol&&!/^[A-Z0-9]{2,20}$/.test(rawSymbol))return NextResponse.json({error:'Invalid symbol'},{status:400,headers:{'Cache-Control':'no-store'}});
  const symbol=rawSymbol;

  try {
    const metrics = await getForecastMetrics(symbol);
    return NextResponse.json(
      {
        enabled: Boolean(process.env.DATABASE_URL),
        symbol: symbol ?? 'ALL',
        metrics,
        dataValid: metrics !== null || !process.env.DATABASE_URL,
      },
      { headers: { 'Cache-Control': 'no-store' } },
    );
  } catch {
    return NextResponse.json(
      {
        enabled: Boolean(process.env.DATABASE_URL),
        symbol: symbol ?? 'ALL',
        metrics: null,
        dataValid: false,
        warning: 'Forecast metrics are temporarily unavailable.',
      },
      { status: 503, headers: { 'Cache-Control': 'no-store' } },
    );
  }
}
