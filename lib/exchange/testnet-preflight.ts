import type { ExchangeCredentials, ExchangePermissions } from './types';

export type TestnetPreflightCheck = { id: string; ok: boolean; detail: string };
export type TestnetPreflightResult = {
  ready: boolean;
  executionAllowed: false;
  environment: string;
  accountType: string;
  symbols: string[];
  checks: TestnetPreflightCheck[];
  blockers: string[];
};

function positive(value: unknown): number | null {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : null;
}

export function evaluateTestnetPreflight(input: {
  credentials: Pick<ExchangeCredentials, 'environment' | 'accountType'>;
  permissions?: ExchangePermissions | null;
  connected?: boolean;
  markets: unknown;
  symbols: string[];
}): TestnetPreflightResult {
  const checks: TestnetPreflightCheck[] = [];
  const add = (id: string, ok: boolean, detail: string) => checks.push({ id, ok, detail });
  const environment = String(input.credentials.environment || '').toUpperCase();
  const accountType = String(input.credentials.accountType || '').toUpperCase();
  add('exchange_connection', input.connected === true,
    input.connected === true ? 'Exchange read-only account check succeeded.' : 'Exchange connection could not be verified.');
  add('testnet_environment', environment === 'TESTNET',
    environment === 'TESTNET' ? 'Connected account uses exchange Testnet.' : 'Execution certification requires TESTNET; LIVE is blocked.');
  add('futures_account', accountType === 'FUTURES',
    accountType === 'FUTURES' ? 'USD-M Futures account selected.' : 'This preflight certifies USD-M Futures only.');
  add('trading_permission', input.permissions?.trading === true,
    input.permissions?.trading === true ? 'Exchange reports trading permission enabled.' : 'Exchange trading permission is missing or unverified.');

  const rows = input.markets && typeof input.markets === 'object' &&
    Array.isArray((input.markets as Record<string, unknown>).symbols)
    ? (input.markets as { symbols: unknown[] }).symbols : [];
  const requested = [...new Set(input.symbols.map(s => s.trim().toUpperCase()).filter(Boolean))];
  const validSymbolSyntax = requested.length > 0 && requested.length <= 20 &&
    requested.every(s => /^[A-Z0-9]{2,20}$/.test(s));
  add('symbol_request', validSymbolSyntax,
    validSymbolSyntax ? `${requested.length} requested symbol(s) passed syntax checks.` : 'Provide 1–20 unique valid symbols.');

  for (const symbol of requested) {
    const row = rows.find(item => item && typeof item === 'object' &&
      String((item as Record<string, unknown>).symbol || '').toUpperCase() === symbol) as Record<string, unknown> | undefined;
    if (!row) {
      add(`market:${symbol}`, false, `${symbol} is absent from exchange Futures market metadata.`);
      continue;
    }
    const filters = Array.isArray(row.filters) ? row.filters as Array<Record<string, unknown>> : [];
    const filter = (type: string) => filters.find(f => String(f.filterType || '').toUpperCase() === type);
    const price = filter('PRICE_FILTER');
    const lot = filter('LOT_SIZE');
    const marketLot = filter('MARKET_LOT_SIZE');
    const minNotional = filter('MIN_NOTIONAL') || filter('NOTIONAL');
    const statusOk = row.status === 'TRADING';
    const contractOk = row.contractType === 'PERPETUAL';
    const quoteOk = row.quoteAsset === 'USDT';
    const filtersOk = Boolean(
      price && positive(price.tickSize) &&
      lot && positive(lot.stepSize) && positive(lot.minQty) &&
      marketLot && positive(marketLot.stepSize) && positive(marketLot.minQty) &&
      minNotional && positive(minNotional.notional ?? minNotional.minNotional)
    );
    add(`market:${symbol}`, statusOk && contractOk && quoteOk && filtersOk,
      statusOk && contractOk && quoteOk && filtersOk
        ? `${symbol} is a trading USDT perpetual with usable price, quantity and notional filters.`
        : `${symbol} failed status, contract, quote-asset or exchange-filter validation.`);
  }

  const blockers = checks.filter(c => !c.ok).map(c => c.detail);
  return {
    ready: blockers.length === 0,
    executionAllowed: false,
    environment,
    accountType,
    symbols: requested,
    checks,
    blockers,
  };
}

export type TestnetSymbolFlatnessResult = {
  ready: boolean;
  symbol: string;
  positionAmount: number | null;
  openOrderCount: number | null;
  blockers: string[];
};

/** A certification entry is allowed only on a verified flat symbol with no resting orders. */
export function evaluateTestnetSymbolFlatness(input: {
  symbol: string;
  positions: unknown;
  openOrders: unknown;
}): TestnetSymbolFlatnessResult {
  const symbol = String(input.symbol || '').trim().toUpperCase();
  const blockers: string[] = [];
  if (!/^[A-Z0-9]{2,20}$/.test(symbol)) blockers.push('A valid Futures symbol is required.');
  if (!Array.isArray(input.positions)) blockers.push('Exchange position snapshot is unavailable or malformed.');
  if (!Array.isArray(input.openOrders)) blockers.push('Exchange open-order snapshot is unavailable or malformed.');

  let positionAmount: number | null = null;
  let openOrderCount: number | null = null;
  if (Array.isArray(input.positions) && /^[A-Z0-9]{2,20}$/.test(symbol)) {
    const row = input.positions.find(item => item && typeof item === 'object' &&
      String((item as Record<string, unknown>).symbol || '').toUpperCase() === symbol) as Record<string, unknown> | undefined;
    positionAmount = row === undefined ? 0 : Number(row.positionAmt);
    if (!Number.isFinite(positionAmount)) {
      positionAmount = null;
      blockers.push('Exchange position amount is invalid or unavailable.');
    } else if (positionAmount !== 0) {
      blockers.push('Certification requires zero existing position on this symbol; no entry order was submitted.');
    }
  }
  if (Array.isArray(input.openOrders) && /^[A-Z0-9]{2,20}$/.test(symbol)) {
    const matching = input.openOrders.filter(item => item && typeof item === 'object' &&
      String((item as Record<string, unknown>).symbol || '').toUpperCase() === symbol);
    openOrderCount = matching.length;
    if (matching.length > 0) blockers.push('Certification requires no existing open orders on this symbol; no entry order was submitted.');
  }
  return { ready: blockers.length === 0, symbol, positionAmount, openOrderCount, blockers };
}
