import test from 'node:test';
import assert from 'node:assert/strict';
import { analyzeDerivativesPressure } from '../lib/dro-cognitive-core/derivatives-pressure-analyzer';

const now = 1_800_000_000_000;
const input = {
  symbol: 'BTCUSDT',
  now,
  openInterest: [
    { symbol: 'BTCUSDT', period: '5m', timestamp: now - 10 * 60_000, sumOpenInterest: 100, sumOpenInterestValue: 6_000_000 },
    { symbol: 'BTCUSDT', period: '5m', timestamp: now - 5 * 60_000, sumOpenInterest: 102, sumOpenInterestValue: 6_200_000 },
  ],
  funding: [{ symbol: 'BTCUSDT', fundingTime: now - 60_000, fundingRate: 0.0008, markPrice: 60_000 }],
  liquidations: [{
    symbol: 'BTCUSDT', orderId: '1', eventTime: now - 30_000, tradeTime: now - 30_000,
    liquidationSide: 'LONG' as const, orderSide: 'SELL' as const, orderType: 'LIMIT',
    averagePrice: 60_000, lastFilledQuantity: 1, lastFillNotional: 60_000, cumulativeFilledQuantity: 1,
  }],
  collector: { connected: true, lastHeartbeatAt: now - 10_000, lastEventAt: now - 30_000, queueDepth: 0, receivedEvents: 100 },
  priceChangePct: 0.8,
  takerBuySellRatio: 1.2,
};

test('derivatives analyzer returns a research-only long setup when all aligned evidence exists', () => {
  const report = analyzeDerivativesPressure(input);
  assert.equal(report.status, 'SETUP_CANDIDATE');
  assert.equal(report.bias, 'LONG');
  assert.equal(report.decision.directionalApproval, false);
  assert.equal(report.decision.liveOrdersCreated, false);
  assert.equal(report.confidenceIsWinProbability, false);
});

test('missing or stale evidence forces NO_TRADE and never invents zero liquidation activity', () => {
  const report = analyzeDerivativesPressure({
    ...input,
    collector: { ...input.collector, connected: false },
    funding: [],
  });
  assert.equal(report.status, 'NO_TRADE');
  assert.equal(report.bias, 'NEUTRAL');
  assert.ok(report.missingEvidence.length >= 2);
  assert.ok(report.warnings.some(x => x.includes('incomplete snapshots')));
});

test('symbol isolation, stale open interest and malformed market inputs cannot create a setup', () => {
  const report = analyzeDerivativesPressure({
    ...input,
    openInterest: input.openInterest.map(x => ({ ...x, symbol: 'ETHUSDT' })),
    priceChangePct: null,
    takerBuySellRatio: 0,
  });
  assert.equal(report.status, 'NO_TRADE');
  assert.equal(report.bias, 'NEUTRAL');
  assert.equal(report.metrics.openInterestChangePct, null);
});

test('open-interest contraction with liquidation pressure is context only, not a reversal signal', () => {
  const report = analyzeDerivativesPressure({
    ...input,
    openInterest: [
      { ...input.openInterest[0], sumOpenInterest: 102 },
      { ...input.openInterest[1], sumOpenInterest: 100 },
    ],
    funding: [{ ...input.funding[0], fundingRate: -0.0001 }],
    liquidations: [{ ...input.liquidations[0], liquidationSide: 'SHORT' as const, orderSide: 'BUY' as const }],
    priceChangePct: -0.5,
    takerBuySellRatio: 0.8,
  });
  assert.equal(report.status, 'CONTEXT_ONLY');
  assert.equal(report.bias, 'NEUTRAL');
});

test('stale open-interest and funding cannot support a derivatives setup', () => {
  const staleOi = analyzeDerivativesPressure({
    ...input,
    openInterest: input.openInterest.map(point => ({ ...point, timestamp: point.timestamp - 6 * 60_000 })),
  });
  assert.equal(staleOi.status, 'NO_TRADE');
  assert.equal(staleOi.metrics.openInterestChangePct, null);
  assert.ok(staleOi.missingEvidence.some(item => item.includes('latest no older than 10 minutes')));

  const staleFunding = analyzeDerivativesPressure({
    ...input,
    funding: input.funding.map(event => ({ ...event, fundingTime: now - 10 * 60 * 60_000 })),
  });
  assert.equal(staleFunding.status, 'NO_TRADE');
  assert.equal(staleFunding.metrics.fundingRate, null);
  assert.ok(staleFunding.missingEvidence.some(item => item.includes('no older than 9 hours')));
});
