import { consumeRateLimit } from '@/lib/request-guard';
import { validateOrderBookLevels } from '@/lib/market-feed-validation';
import { NextRequest, NextResponse } from 'next/server';

export const dynamic = 'force-dynamic';
const TIMEOUT_MS = 2500;

export async function GET(request: NextRequest) {
  const rate = consumeRateLimit(request, 'market-orderbook', 120);
  if (!rate.allowed) return NextResponse.json(
    { error: 'Too many requests. Please retry shortly.' },
    { status: 429, headers: { 'Retry-After': String(rate.retryAfter), 'Cache-Control': 'no-store' } },
  );

  const marketType = (request.nextUrl.searchParams.get('market') || 'FUTURES').toUpperCase();
  const rawSymbol = (request.nextUrl.searchParams.get('symbol') || 'BTCUSDT').toUpperCase();
  if (!['SPOT', 'FUTURES'].includes(marketType) || !/^[A-Z0-9]{2,20}$/.test(rawSymbol)) {
    return NextResponse.json({ error: 'Invalid market symbol.' }, { status: 400, headers: { 'Cache-Control': 'no-store' } });
  }
  const parsedLimit = Number(request.nextUrl.searchParams.get('limit') || 50);
  const limit = Math.min(100, Math.max(20, Number.isFinite(parsedLimit) ? Math.floor(parsedLimit) : 50));
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const started = performance.now();
    const response = await fetch(
      `${marketType === 'SPOT' ? 'https://data-api.binance.vision/api/v3/depth' : 'https://fapi.binance.com/fapi/v1/depth'}?symbol=${encodeURIComponent(rawSymbol)}&limit=${limit}`,
      { signal: controller.signal, cache: 'no-store', headers: { accept: 'application/json' } },
    );
    if (!response.ok) throw new Error(`Futures order book provider returned HTTP ${response.status}.`);
    const snapshot: unknown = await response.json();
    if (!snapshot || typeof snapshot !== 'object' || Array.isArray(snapshot)) throw new Error('Malformed Futures order book response.');
    const book = snapshot as { lastUpdateId?: unknown; bids?: unknown; asks?: unknown };
    const validated = validateOrderBookLevels(book.bids, book.asks);
    if (!validated.valid) {
      return NextResponse.json(
        { error: 'Futures order book failed integrity validation.', dataValid: false },
        { status: 503, headers: { 'Cache-Control': 'no-store', 'X-Data-Quality': 'invalid' } },
      );
    }
    const bids = validated.bids;
    const asks = validated.asks;
    const buyValue = bids.reduce((sum, level) => sum + level.value, 0);
    const sellValue = asks.reduce((sum, level) => sum + level.value, 0);
    const total = buyValue + sellValue;
    if (!Number.isFinite(total) || total <= 0) throw new Error('Futures order book has invalid aggregate depth.');
    const buyPct = buyValue / total * 100;
    const imbalanceNotional = buyValue - sellValue;
    return NextResponse.json({
      symbol: rawSymbol, bids, asks, buyValue, sellValue, buyPct, sellPct: 100 - buyPct,
      imbalance: imbalanceNotional / total * 100, imbalanceNotional,
      lastUpdateId: book.lastUpdateId, latencyMs: Math.round(performance.now() - started),
      source: marketType === 'SPOT' ? 'Binance Spot' : 'Binance USD-M Futures', marketType,
      fetchedAt: new Date().toISOString(), dataValid: true,
    }, { headers: { 'Cache-Control': 'no-store', 'X-Data-Quality': 'valid' } });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : 'Futures order book unavailable', dataValid: false },
      { status: 503, headers: { 'Cache-Control': 'no-store' } },
    );
  } finally {
    clearTimeout(timer);
  }
}
