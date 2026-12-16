import type { AccountType } from './types';

/** These command paths calculate Spot balances and long-only SELL exits. */
export function assertSpotOnlyTradeCommand(accountType: AccountType, operation: string): void {
  if (accountType !== 'SPOT') {
    throw new Error(`Futures account is not supported for ${operation}; use the dedicated Futures position executor.`);
  }
}

/** Block live autonomous Futures entries until native entry, protection and reconciliation are certified together. */
export function getAutonomousExecutionBlocker(accountType: AccountType): string | null {
  if (accountType === 'FUTURES') {
    return 'AUTONOMOUS Futures execution is temporarily blocked: the production order path is not yet wired to verified Futures position protection and lifecycle reconciliation. Use PAPER/CONFIRM or the separately gated Testnet certification harness.';
  }
  return null;
}
