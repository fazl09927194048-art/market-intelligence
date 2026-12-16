import { NextRequest, NextResponse } from 'next/server';
import { getAdvancedMarketData } from '@/lib/market-advanced';
import { analyzeTechnical } from '@/lib/technical';

export const dynamic = 'force-dynamic';

export async function GET(request: NextRequest) {
  try {
    const q = new URL(request.url).searchParams;
    const data = await getAdvancedMarketData(q.get('symbol') ?? 'BTCUSDT', q.get('interval') ?? '15m', q.get('limit') ?? '200');
    const usingFutures = data.futures.candles.length >= 20;
    const candles = usingFutures ? data.futures.candles : data.spot.candles;
    const activeBook = usingFutures ? data.futures.orderBook : data.spot.orderBook;
    const technical = analyzeTechnical(candles, activeBook.bids, activeBook.asks);
    const candleSourceHealthy = usingFutures
      ? data.sourceHealth['Binance Futures OHLCV'] === 'healthy'
      : data.sourceHealth['Binance Spot OHLCV'] === 'healthy';
    const usable = candles.length >= 20 && candleSourceHealthy;
    const marketWarnings = usingFutures ? [] : ['Futures candles unavailable or insufficient; Spot candles used as fallback.'];
    if (usingFutures && (!activeBook.bids.length || !activeBook.asks.length)) marketWarnings.push('Futures order book unavailable; Spot depth was not mixed into Futures technical analysis.');
    return NextResponse.json({
      symbol: data.symbol,
      technical,
      candleSource:usingFutures ? 'BINANCE_USDM_FUTURES' : 'BINANCE_SPOT_FALLBACK',
      marketDataMode:usingFutures ? 'FUTURES_PRIMARY' : 'SPOT_FALLBACK',
      market: { spotPrice:data.spot.price, futuresPrice:data.futures.price, fundingRate:data.futures.fundingRate, openInterest:data.futures.openInterest },
      sourceHealth:data.sourceHealth,
      warnings:[...marketWarnings,...data.warnings,...technical.warnings],
      dataValid:usable,
      fetchedAt:data.fetchedAt
    }, { status:usable ? 200 : 503, headers:{'Cache-Control':'no-store','Access-Control-Allow-Origin':'*'} });
  } catch (error) {
    return NextResponse.json({
      symbol: qSymbol(request),
      dataValid:false,
      error:'Market analysis is temporarily unavailable.',
      detail:error instanceof Error ? error.message.slice(0,300) : 'Unknown market data error'
    }, { status:503, headers:{'Cache-Control':'no-store','Access-Control-Allow-Origin':'*'} });
  }
}

function qSymbol(request: NextRequest) {
  const value = request.nextUrl.searchParams.get('symbol')?.toUpperCase().replace(/[^A-Z0-9]/g,'').slice(0,20);
  return value || 'BTCUSDT';
}
