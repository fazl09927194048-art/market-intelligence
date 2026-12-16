import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizePhoneActionResultState } from '../lib/phone-action-validation';

test('requires an explicit remote action result state',()=>{
  assert.throws(()=>normalizePhoneActionResultState(undefined),/STATE_REQUIRED/);
  assert.throws(()=>normalizePhoneActionResultState(null),/STATE_REQUIRED/);
  assert.equal(normalizePhoneActionResultState('success'),'SUCCESS');
  assert.equal(normalizePhoneActionResultState('VERIFYING'),'VERIFYING');
});

test('rejects unknown remote action result states',()=>{
  assert.throws(()=>normalizePhoneActionResultState('DONE'),/INVALID_ACTION_RESULT_STATE/);
  assert.throws(()=>normalizePhoneActionResultState('REQUESTED'),/INVALID_ACTION_RESULT_STATE/);
});
