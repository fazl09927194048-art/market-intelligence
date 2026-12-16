import { NextResponse } from 'next/server';
import { getMarketService } from '@/lib/market-provider';

export const dynamic = 'force-dynamic';

export async function GET() {
  try {
    const market = await getMarketService();
    const dataAvailable = market.markets.length > 0;
    const dataValid = dataAvailable && market.markets.every(x => x.quality === 'live');
    const status = dataValid ? 'healthy' : dataAvailable ? 'degraded' : 'unavailable';
    return NextResponse.json({
      ok: true,
      status,
      service: 'market-intelligence',
      timestamp: new Date().toISOString(),
      market: {
        status,
        provider: market.provider,
        selectedProvider: market.selectedProvider,
        attemptedProviders: market.attemptedProviders,
        dataAvailable,
        dataValid,
        liveSnapshots: market.markets.filter(x => x.quality === 'live').length,
        staleSnapshots: market.markets.filter(x => x.quality === 'stale').length,
        invalidSnapshots: market.markets.filter(x => x.quality === 'invalid').length,
        sourceHealth: market.sourceHealth,
        warnings: market.warnings,
      },
    }, { headers: { 'Cache-Control': 'no-store' } });
  } catch {
    return NextResponse.json({
      ok: false,
      status: 'unavailable',
      service: 'market-intelligence',
      timestamp: new Date().toISOString(),
      market: { status: 'unavailable', provider: 'unavailable', selectedProvider: 'unavailable', attemptedProviders: [], dataAvailable: false, dataValid: false, liveSnapshots: 0, staleSnapshots: 0, invalidSnapshots: 0, sourceHealth: {}, warnings: ['Health check failed safely.'] },
    }, { status: 503, headers: { 'Cache-Control': 'no-store' } });
  }
}
