import { consumeRateLimit } from '@/lib/request-guard';
import { NextRequest, NextResponse } from 'next/server';
import { isPriceCacheUsable, normalizeBinanceTickerRows } from '@/lib/price-snapshot-validation';

export const dynamic = 'force-dynamic';

const DEFAULT_SYMBOLS = ['BTCUSDT','ETHUSDT','SOLUSDT','BNBUSDT','XRPUSDT','ADAUSDT'];
const TIMEOUT_MS = 2500;
const STALE_CACHE_MAX_AGE_MS = 10_000;
let cache: { at: number; data: Record<string, unknown> } | null = null;

export async function GET(request: NextRequest) {
  const rate=consumeRateLimit(request,'market-price',120);
  if(!rate.allowed)return NextResponse.json({error:'Too many requests. Please retry shortly.'},{status:429,headers:{'Retry-After':String(rate.retryAfter),'Cache-Control':'no-store'}});

  const symbols = (request.nextUrl.searchParams.get('symbols') || DEFAULT_SYMBOLS.join(','))
    .toUpperCase().split(',').map(s => s.trim().replace(/[^A-Z0-9]/g, '')).filter(Boolean).slice(0, 20);
  const unique = [...new Set(symbols.length ? symbols : DEFAULT_SYMBOLS)];
  const now = Date.now();
  if (cache && isPriceCacheUsable(cache.at, now, 800) && unique.every(s => cache!.data[s])) {
    return NextResponse.json({ ...cache.data, serverAt: new Date().toISOString(), cached: true, stale: false, dataValid: true, latencyMs: 0 }, { headers: { 'Cache-Control': 'no-store' } });
  }

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
    const started = performance.now();
    try {
      const response = await fetch(`https://data-api.binance.vision/api/v3/ticker/24hr?symbols=${encodeURIComponent(JSON.stringify(unique))}`, {
        signal: controller.signal,
        cache: 'no-store',
        headers: { accept: 'application/json' },
      });
      if (!response.ok) throw new Error(`Binance market data ${response.status}`);
      const rows: unknown = await response.json();
      const data = normalizeBinanceTickerRows(rows, unique);
      if (!data) throw new Error('Binance returned an incomplete or invalid ticker snapshot.');
      const latencyMs = Math.round(performance.now() - started);
      cache = { at: Date.now(), data };
      return NextResponse.json({ ...data, serverAt: new Date().toISOString(), cached: false, stale: false, dataValid: true, latencyMs }, { headers: { 'Cache-Control': 'no-store' } });
    } finally {
      clearTimeout(timer);
    }
  } catch (error) {
    const stale = cache && isPriceCacheUsable(cache.at, Date.now(), STALE_CACHE_MAX_AGE_MS) && unique.every(s => cache!.data[s]);
    if (stale) {
      return NextResponse.json({
        ...cache!.data,
        serverAt: new Date().toISOString(),
        cached: true,
        stale: true,
        dataValid: false,
        cacheAgeMs: Date.now() - cache!.at,
        error: 'Live price provider temporarily unavailable; showing the last successful snapshot.'
      }, { status: 200, headers: { 'Cache-Control': 'no-store', 'X-Data-Stale': 'true' } });
    }
    return NextResponse.json({ error: error instanceof Error ? error.message : 'Live price unavailable', serverAt: new Date().toISOString(), cached: false, stale: false, dataValid: false }, { status: 503, headers: { 'Cache-Control': 'no-store' } });
  }
}
