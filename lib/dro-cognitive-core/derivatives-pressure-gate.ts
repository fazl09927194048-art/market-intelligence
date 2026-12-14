import type { DerivativesPressureReport } from './derivatives-pressure-analyzer';

export type DerivativesPressureGate = {
  status: 'NOT_PROVIDED' | 'PASS_CONTEXT_ONLY' | 'VETO';
  eligibleAsContext: boolean;
  vetoesDirectionalProposal: boolean;
  reasons: string[];
  generatedAt: number | null;
};

/**
 * Veto-only governance adapter. A derivatives setup can never approve a trade;
 * it can only fail to corroborate a proposed direction and force abstention.
 */
export function evaluateDerivativesPressureGate(input: {
  report?: DerivativesPressureReport | null;
  generatedAt?: number | null;
  symbol: string;
  proposedAction: 'LONG' | 'SHORT' | 'NO_TRADE';
  nowMs?: number;
  maxAgeMs?: number;
}): DerivativesPressureGate {
  if (!input.report) {
    return {
      status: 'NOT_PROVIDED',
      eligibleAsContext: false,
      vetoesDirectionalProposal: input.proposedAction !== 'NO_TRADE',
      reasons: ['Derivatives pressure evidence was not attached to this decision packet.'],
      generatedAt: null,
    };
  }

  const now = input.nowMs ?? Date.now();
  const generatedAt = input.generatedAt ?? null;
  const maxAgeMs = input.maxAgeMs ?? 90_000;
  const reasons: string[] = [];
  if (!Number.isSafeInteger(now) || now < 0 || !Number.isSafeInteger(maxAgeMs) || maxAgeMs < 1) {
    reasons.push('Derivatives gate clock or freshness policy is invalid.');
  }
  if (!Number.isSafeInteger(generatedAt) || generatedAt === null || generatedAt > now ||
      now - generatedAt > maxAgeMs) {
    reasons.push('Derivatives pressure snapshot is missing, future-dated or stale.');
  }
  if (input.report.symbol !== input.symbol.trim().toUpperCase()) {
    reasons.push('Derivatives pressure symbol does not match the decision symbol.');
  }
  if (input.report.status !== 'SETUP_CANDIDATE') {
    reasons.push('Derivatives pressure did not produce a complete setup candidate.');
  }
  if (input.report.missingEvidence.length > 0) {
    reasons.push('Derivatives pressure report still has missing required evidence.');
  }
  if (input.proposedAction !== 'NO_TRADE' && input.report.bias !== input.proposedAction) {
    reasons.push('Derivatives pressure bias does not corroborate the proposed direction.');
  }

  const vetoesDirectionalProposal = input.proposedAction !== 'NO_TRADE' && reasons.length > 0;
  return {
    status: reasons.length ? 'VETO' : 'PASS_CONTEXT_ONLY',
    eligibleAsContext: reasons.length === 0,
    vetoesDirectionalProposal,
    reasons,
    generatedAt,
  };
}
