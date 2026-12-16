import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateDerivativesPressureGate } from '../lib/dro-cognitive-core/derivatives-pressure-gate';
import type { DerivativesPressureReport } from '../lib/dro-cognitive-core/derivatives-pressure-analyzer';

const report: DerivativesPressureReport = {
  version: 'dro-derivatives-pressure-v1',
  symbol: 'BTCUSDT',
  status: 'SETUP_CANDIDATE',
  bias: 'LONG',
  pressureScore: 72,
  evidenceQuality: 'HIGH',
  pressureScoreIsHeuristic: true,
  confidenceIsWinProbability: false,
  metrics: {
    openInterestChangePct: 0.8, fundingRate: 0.001, fundingPercent: 0.1,
    longLiquidationNotional: 100, shortLiquidationNotional: 10,
    liquidationImbalance: -0.81, priceChangePct: 0.6, takerBuySellRatio: 1.2,
  },
  evidence: ['validated fixture'],
  warnings: [],
  missingEvidence: [],
  decision: {
    directionalApproval: false,
    liveOrdersCreated: false,
    requiredConfirmations: ['multi-timeframe', 'order book', 'risk'],
  },
};

test('matching fresh derivatives context passes as corroboration only, never approval', () => {
  const result = evaluateDerivativesPressureGate({
    report, generatedAt: 1_000_000, nowMs: 1_010_000,
    symbol: 'BTCUSDT', proposedAction: 'LONG',
  });
  assert.equal(result.status, 'PASS_CONTEXT_ONLY');
  assert.equal(result.eligibleAsContext, true);
  assert.equal(result.vetoesDirectionalProposal, false);
  assert.equal(report.decision.directionalApproval, false);
});

test('missing, stale, future, mismatched and incomplete evidence vetoes a directional proposal', () => {
  const missing = evaluateDerivativesPressureGate({ report: null, generatedAt: null, nowMs: 1_010_000, symbol: 'BTCUSDT', proposedAction: 'LONG' });
  assert.equal(missing.status, 'NOT_PROVIDED');
  assert.equal(missing.vetoesDirectionalProposal, false);
  const cases = [
    { report, generatedAt: 800_000 },
    { report, generatedAt: 1_020_000 },
    { report: { ...report, symbol: 'ETHUSDT' }, generatedAt: 1_000_000 },
    { report: { ...report, status: 'NO_TRADE' as const }, generatedAt: 1_000_000 },
    { report: { ...report, missingEvidence: ['open interest'] }, generatedAt: 1_000_000 },
  ];
  for (const item of cases) {
    const result = evaluateDerivativesPressureGate({
      ...item, nowMs: 1_010_000, symbol: 'BTCUSDT', proposedAction: 'LONG',
    });
    assert.equal(result.vetoesDirectionalProposal, true);
    assert.equal(result.status, 'VETO');
  }
});

test('opposing derivatives bias vetoes, while NO_TRADE is never converted into approval', () => {
  const opposing = evaluateDerivativesPressureGate({
    report: { ...report, bias: 'SHORT' }, generatedAt: 1_000_000,
    nowMs: 1_010_000, symbol: 'BTCUSDT', proposedAction: 'LONG',
  });
  assert.equal(opposing.vetoesDirectionalProposal, true);
  const abstain = evaluateDerivativesPressureGate({
    report, generatedAt: 1_000_000, nowMs: 1_010_000,
    symbol: 'BTCUSDT', proposedAction: 'NO_TRADE',
  });
  assert.equal(abstain.vetoesDirectionalProposal, false);
  assert.equal(abstain.eligibleAsContext, true);
});
