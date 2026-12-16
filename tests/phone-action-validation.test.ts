import test from 'node:test';
import assert from 'node:assert/strict';
import { validatePhoneAction } from '../lib/phone-action-validation';

test('normalizes and accepts navigation actions', () => {
  const result = validatePhoneAction('back', {});
  assert.equal(result.actionType, 'BACK');
  assert.equal(result.serialized, '{}');
});

test('rejects unknown action types', () => {
  assert.throws(() => validatePhoneAction('OPEN_SETTINGS', {}), /UNSUPPORTED_PHONE_ACTION/);
});

test('requires bounded numeric coordinates for tap and long press', () => {
  assert.deepEqual(validatePhoneAction('TAP', { x: 0, y: 10000 }).payload, { x: 0, y: 10000 });
  assert.throws(() => validatePhoneAction('TAP', { x: '10', y: 20 }), /INVALID_TAP_COORDINATES/);
  assert.throws(() => validatePhoneAction('LONG_PRESS', { x: 10001, y: 20 }), /INVALID_TAP_COORDINATES/);
});

test('requires four bounded coordinates for swipe', () => {
  assert.equal(validatePhoneAction('SWIPE', { x1: 1, y1: 2, x2: 3, y2: 4 }).actionType, 'SWIPE');
  assert.throws(() => validatePhoneAction('SWIPE', { x1: 1, y1: 2, x2: 3 }), /INVALID_SWIPE_COORDINATES/);
});

test('validates scroll direction and amount and supplies safe defaults', () => {
  assert.deepEqual(validatePhoneAction('SCROLL', {}).payload, { direction: 'down', amount: 0.7 });
  assert.throws(() => validatePhoneAction('SCROLL', { direction: 'sideways', amount: 0.5 }), /INVALID_SCROLL_PARAMETERS/);
  assert.throws(() => validatePhoneAction('SCROLL', { direction: 'up', amount: 1 }), /INVALID_SCROLL_PARAMETERS/);
});

test('limits text entry and rejects empty text', () => {
  assert.equal(validatePhoneAction('TYPE_TEXT', { text: 'hello' }).actionType, 'TYPE_TEXT');
  assert.throws(() => validatePhoneAction('TYPE_TEXT', { text: '   ' }), /INVALID_TEXT_PAYLOAD/);
  assert.throws(() => validatePhoneAction('TYPE_TEXT', { text: 'x'.repeat(2001) }), /INVALID_TEXT_PAYLOAD/);
});

test('caps serialized action payload size', () => {
  assert.throws(() => validatePhoneAction('BACK', { note: 'x'.repeat(9000) }), /PHONE_ACTION_PAYLOAD_TOO_LARGE/);
});
