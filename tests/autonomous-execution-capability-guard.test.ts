import test from 'node:test';
import assert from 'node:assert/strict';
import { getAutonomousExecutionBlocker } from '../lib/exchange/account-capability-guards';

test('blocks autonomous Futures until the complete protection lifecycle is certified', () => {
  const blocker = getAutonomousExecutionBlocker('FUTURES');
  assert.equal(typeof blocker, 'string');
  assert.match(blocker || '', /Futures execution is temporarily blocked/);
  assert.match(blocker || '', /protection and lifecycle reconciliation/);
});

test('does not block the existing Spot autonomous capability path', () => {
  assert.equal(getAutonomousExecutionBlocker('SPOT'), null);
});
