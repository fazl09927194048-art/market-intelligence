export type MarketSnapshot = {
  symbol: string;
  name: string;
  price: number;
  change24h: number;
  volume24h?: number;
  marketCap?: number;
  source: string;
  fetchedAt: string;
  freshnessMs: number;
  quality: 'live' | 'stale' | 'invalid';
};

export type MarketProviderResult = {
  markets: MarketSnapshot[];
  provider: string;
  warnings: string[];
  fetchedAt: string;
  sourceHealth: Record<string, 'healthy' | 'degraded' | 'down'>;
};

type Asset = readonly [string, string, string];

const ASSETS: readonly Asset[] = [
  ['BTC','Bitcoin','bitcoin'],
  ['ETH','Ethereum','ethereum'],
  ['SOL','Solana','solana'],
  ['BNB','BNB','binancecoin'],
  ['XRP','XRP','ripple'],
  ['ADA','Cardano','cardano'],
  ['DOGE','Dogecoin','dogecoin'],
  ['TRX','TRON','tron'],
  ['LINK','Chainlink','chainlink'],
  ['DOT','Polkadot','polkadot'],
  ['LTC','Litecoin','litecoin'],
  ['AVAX','Avalanche','avalanche-2'],
  ['SHIB','Shiba Inu','shiba-inu'],
  ['TON','Toncoin','the-open-network'],
] as const;

import { getCustomMarketSymbols } from './shared-watchlist';

const REQUEST_TIMEOUT_MS = 7000;
const MAX_SNAPSHOT_AGE_MS = 120_000;

async function json(url: string, init?: RequestInit) {
  const r = await fetch(url, {
    ...init,
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    cache: 'no-store',
    headers: { accept: 'application/json', ...(init?.headers || {}) },
  });
  if (!r.ok) throw new Error(`${r.status} ${url}`);
  return r.json();
}

function validNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

export function assessSnapshotFreshness(fetchedAt: string, now = Date.now()): { freshnessMs: number; quality: 'live' | 'stale' } {
  const fetchedAtMs = Date.parse(fetchedAt);
  // Allow up to 30 seconds of provider clock skew; larger future timestamps are treated as unknown/stale.
  const freshnessMs = Number.isFinite(fetchedAtMs) && fetchedAtMs > 0 && fetchedAtMs <= now + 30_000
    ? Math.max(0, now - fetchedAtMs)
    : Number.POSITIVE_INFINITY;
  return { freshnessMs, quality: freshnessMs <= MAX_SNAPSHOT_AGE_MS ? 'live' : 'stale' };
}

function makeSnapshot(input: Omit<MarketSnapshot, 'freshnessMs' | 'quality'>): MarketSnapshot {
  return { ...input, ...assessSnapshotFreshness(input.fetchedAt) };
}

function sourceTimestamp(value: unknown, unitMs = 1000): string {
  const timestamp = typeof value === 'number' ? value : Number(value);
  const milliseconds = timestamp * unitMs;
  if (!Number.isFinite(milliseconds) || milliseconds <= 0 || milliseconds > Date.now() + 30_000) {
    return new Date(0).toISOString();
  }
  return new Date(milliseconds).toISOString();
}

function validateSnapshot(row: MarketSnapshot): boolean {
  return validNumber(row.price) && row.price > 0 &&
    validNumber(row.change24h) &&
    (row.volume24h === undefined || (validNumber(row.volume24h) && row.volume24h >= 0)) &&
    (row.marketCap === undefined || (validNumber(row.marketCap) && row.marketCap >= 0));
}

async function coinGecko(assets: readonly Asset[]): Promise<MarketSnapshot[]> {
  const ids = assets.map(x => x[2]).join(',');
  const data = await json(`https://api.coingecko.com/api/v3/simple/price?ids=${ids}&vs_currencies=usd&include_24hr_change=true&include_24hr_vol=true&include_market_cap=true&include_last_updated_at=true`);
  return assets.map(([symbol, name, id]) => makeSnapshot({
    symbol,
    name,
    price: Number(data[id]?.usd),
    change24h: Number(data[id]?.usd_24h_change),
    volume24h: Number(data[id]?.usd_24h_vol),
    marketCap: Number(data[id]?.usd_market_cap),
    source: 'CoinGecko',
    fetchedAt: sourceTimestamp(data[id]?.last_updated_at),
  })).filter(validateSnapshot);
}

async function binance(assets: readonly Asset[]): Promise<MarketSnapshot[]> {
  // An unsupported custom ticker must not discard valid rows for all other symbols.
  const rows = await Promise.allSettled(assets.map(([symbol]) =>
    json(`https://data-api.binance.vision/api/v3/ticker/24hr?symbol=${symbol}USDT`)
  ));
  return rows.flatMap((result, i) => {
    if (result.status !== 'fulfilled') return [];
    const r = result.value as Record<string, unknown>;
    const snapshot = makeSnapshot({
      symbol: assets[i][0],
      name: assets[i][1],
      price: Number(r.lastPrice),
      change24h: Number(r.priceChangePercent),
      volume24h: Number(r.quoteVolume),
      source: 'Binance',
      fetchedAt: sourceTimestamp(r.closeTime ?? r.closeTimeMs, 1),
    });
    return validateSnapshot(snapshot) ? [snapshot] : [];
  });
}

async function cryptoCompare(assets: readonly Asset[]): Promise<MarketSnapshot[]> {
  const symbols = assets.map(x => x[0]).join(',');
  const data = await json(`https://min-api.cryptocompare.com/data/pricemultifull?fsyms=${symbols}&tsyms=USD`);
  const raw = data?.RAW ?? {};
  return assets.map(([symbol, name]) => {
    const r = raw[symbol]?.USD;
    return makeSnapshot({
      symbol,
      name,
      price: Number(r?.PRICE),
      change24h: Number(r?.CHANGEPCT24HOUR),
      volume24h: Number(r?.TOTALVOLUME24HTO),
      marketCap: Number(r?.MKTCAP),
      source: 'CryptoCompare',
      fetchedAt: sourceTimestamp(r?.LASTUPDATE),
    });
  }).filter(validateSnapshot);
}

async function fetchProvider(name: string, fn: () => Promise<MarketSnapshot[]>, expectedCount: number, warnings: string[], health: Record<string, 'healthy' | 'degraded' | 'down'>) {
  try {
    const markets = await fn();
    if (markets.length === expectedCount) {
      health[name] = 'healthy';
      return markets;
    }
    if (markets.length > 0) {
      health[name] = 'degraded';
      warnings.push(`${name} returned partial validated data (${markets.length}/${expectedCount}).`);
      return markets;
    }
    health[name] = 'degraded';
    warnings.push(`${name} returned no validated market rows.`);
  } catch (error) {
    health[name] = 'down';
    warnings.push(`${name} unavailable: ${error instanceof Error ? error.message : 'unknown error'}`);
  }
  return [];
}

export async function getMarkets(): Promise<MarketProviderResult> {
  const customSymbols = await getCustomMarketSymbols().catch(() => []);
  const known = new Set(ASSETS.map(asset => asset[0]));
  const assets: readonly Asset[] = [...ASSETS, ...customSymbols.filter(symbol => !known.has(symbol)).map(symbol => [symbol, symbol, symbol.toLowerCase()] as const)];
  const warnings: string[] = [];
  const sourceHealth: Record<string, 'healthy' | 'degraded' | 'down'> = {};
  const merged = new Map<string, MarketSnapshot>();

  // Merge validated rows from keyless sources so one partial provider cannot hide supported assets.
  // Prefer the exchange's keyless ticker feed for fast, low-friction live snapshots.
  // CoinGecko remains a secondary source to fill gaps and CryptoCompare the final fallback.
  const providers: Array<[string, () => Promise<MarketSnapshot[]>]> = [
    ['Binance', () => binance(assets)],
    ['CoinGecko', () => coinGecko(assets)],
    ['CryptoCompare', () => cryptoCompare(assets)],
  ];

  for (const [name, fn] of providers) {
    const rows = await fetchProvider(name, fn, assets.length, warnings, sourceHealth);
    for (const row of rows) if (!merged.has(row.symbol)) merged.set(row.symbol, row);
    if (merged.size === assets.length) break;
  }

  const markets = assets.map(([symbol]) => merged.get(symbol)).filter((row): row is MarketSnapshot => Boolean(row));
  return {
    markets,
    provider: markets.length ? [...new Set(markets.map(row => row.source))].join(' + ') : 'unavailable',
    warnings,
    fetchedAt: new Date().toISOString(),
    sourceHealth,
  };
}
