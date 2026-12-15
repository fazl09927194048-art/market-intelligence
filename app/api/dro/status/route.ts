import { NextResponse } from 'next/server';
import { getMarketService } from '@/lib/market-provider';
import { getAdvancedMarketData } from '@/lib/market-advanced';
import { getConversationStorageStatus, getPersistentMetrics } from '@/lib/dro-learning-db';
import { consumeRateLimit } from '@/lib/request-guard';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

/**
 * Safe operational status for the DRO workspace.
 * Never returns secret values, connection strings, or provider credentials.
 */
export async function GET(request: Request) {
  const rate=consumeRateLimit(request,'dro-status',30);
  if(!rate.allowed)return NextResponse.json({ok:false,error:'RATE_LIMITED'},{status:429,headers:{'Retry-After':String(rate.retryAfter),'Cache-Control':'no-store'}});
  const timestamp = new Date().toISOString();
  const chatConfigured = Boolean(process.env.DRO_CHAT_API_KEY || process.env.OPENAI_API_KEY);
  const visionConfigured = Boolean(process.env.DRO_VISION_API_KEY || process.env.OPENAI_API_KEY);
  const databaseConfigured = Boolean(process.env.DATABASE_URL);

  let market: Record<string, unknown> = {
    available: false,
    provider: 'unavailable',
    dataValid: false,
    warnings: ['Market status has not been checked.'],
  };
  let marketOk = false;
  let futuresStatus: Record<string, unknown> = { available: false, dataValid: false, warnings: ['Futures primary feed has not been checked.'] };
  try {
    const result = await getMarketService();
    const live = result.markets.filter(item => item.quality === 'live');
    const futures = await getAdvancedMarketData('BTCUSDT','15m',50);
    const futuresReady = futures.futures.price !== null && futures.futures.candles.length >= 20 &&
      futures.sourceHealth['Binance Futures Price'] === 'healthy' &&
      futures.sourceHealth['Binance Futures OHLCV'] === 'healthy';
    marketOk = live.length > 0 && live.length === result.markets.length && futuresReady;
    futuresStatus = {
      available: futures.futures.price !== null || futures.futures.candles.length > 0,
      dataValid: futuresReady,
      symbol: 'BTCUSDT',
      sourceHealth: {
        price: futures.sourceHealth['Binance Futures Price'],
        ohlcv: futures.sourceHealth['Binance Futures OHLCV'],
      },
      candleCount: futures.futures.candles.length,
    };
    market = {
      available: result.markets.length > 0,
      provider: result.selectedProvider,
      dataValid: result.markets.length > 0 && live.length === result.markets.length && futuresReady,
      marketCount: result.markets.length,
      fetchedAt: result.fetchedAt,
      sourceHealth: result.sourceHealth,
      futures: futuresStatus,
      warnings: [...result.warnings, ...(futuresReady ? [] : ['Futures primary feed is unavailable, stale or degraded.'])],
    };
  } catch {
    marketOk = false;
    futuresStatus = { available: false, dataValid: false, warnings: ['Futures primary feed check failed.'] };
    market = { available: false, provider: 'unavailable', dataValid: false, futures: futuresStatus, warnings: ['Market provider check failed.'] };
  }

  let database: Record<string, unknown> = {
    configured: databaseConfigured,
    reachable: false,
    status: databaseConfigured ? 'CHECK_FAILED' : 'NOT_CONFIGURED',
  };
  try {
    if (databaseConfigured) {
      const metrics = await getPersistentMetrics();
      database = {
        configured: true,
        reachable: metrics !== null,
        status: metrics !== null ? 'CONNECTED' : 'NOT_CONNECTED',
        learningSamples: metrics?.samples ?? null,
        evaluatedSamples: metrics?.evaluated ?? null,
      };
    }
  } catch {
    database = { configured: true, reachable: false, status: 'CHECK_FAILED' };
  }

  let conversationStorage: Record<string, unknown> = {
    configured: databaseConfigured,
    reachable: false,
    schemaReady: false,
  };
  try {
    conversationStorage = await getConversationStorageStatus();
  } catch {
    conversationStorage = { configured: databaseConfigured, reachable: false, schemaReady: false };
  }

  const coreReady = marketOk;
  return NextResponse.json({
    ok: coreReady,
    service: 'DRO',
    timestamp,
    readiness: coreReady ? 'READY_WITH_CHECKS' : 'DEGRADED',
    capabilities: {
      internalMarketEngine: true,
      chatProvider: chatConfigured ? 'configured' : 'not_configured_using_internal_fallback',
      imageVisionProvider: visionConfigured ? 'configured' : 'not_configured',
      persistentLearning: databaseConfigured ? 'configured' : 'not_configured',
    },
    market,
    database,
    conversationStorage,
    notes: [
      'Provider configured means environment settings are present; it does not guarantee successful inference.',
      'Market readiness does not certify trade execution or profitability.',
    ],
  }, {
    status: coreReady ? 200 : 503,
    headers: { 'Cache-Control': 'no-store' },
  });
}
