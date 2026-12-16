import type { AccountType } from './types';

/** These command paths calculate Spot balances and long-only SELL exits. */
export function assertSpotOnlyTradeCommand(accountType: AccountType, operation: string): void {
  if (accountType !== 'SPOT') {
    throw new Error(`Futures account is not supported for ${operation}; use the dedicated Futures position executor.`);
  }
}
