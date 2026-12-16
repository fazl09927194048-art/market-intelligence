export type PhoneActionPayload = Record<string, unknown>;
export type ValidatedPhoneAction = { actionType: string; payload: PhoneActionPayload; serialized: string };

const ALLOWED_ACTIONS = new Set(['BACK', 'HOME', 'RECENT', 'TAP', 'LONG_PRESS', 'SWIPE', 'SCROLL', 'TYPE_TEXT']);
const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);
const coordinate = (value: unknown) => finite(value) && value >= 0 && value <= 10000;

export function validatePhoneAction(actionType: string, payload: unknown): ValidatedPhoneAction {
  const normalizedType = String(actionType || '').trim().toUpperCase();
  if (!ALLOWED_ACTIONS.has(normalizedType)) throw new Error('UNSUPPORTED_PHONE_ACTION');
  const p: PhoneActionPayload = payload && typeof payload === 'object' && !Array.isArray(payload)
    ? payload as PhoneActionPayload
    : {};

  if (['TAP', 'LONG_PRESS'].includes(normalizedType) && (!coordinate(p.x) || !coordinate(p.y))) {
    throw new Error('INVALID_TAP_COORDINATES');
  }
  if (normalizedType === 'SWIPE' && (!coordinate(p.x1) || !coordinate(p.y1) || !coordinate(p.x2) || !coordinate(p.y2))) {
    throw new Error('INVALID_SWIPE_COORDINATES');
  }
  if (normalizedType === 'SCROLL') {
    const direction = String(p.direction || 'down');
    const amount = p.amount ?? 0.7;
    if (!['up', 'down'].includes(direction) || !finite(amount) || amount < 0.1 || amount > 0.9) {
      throw new Error('INVALID_SCROLL_PARAMETERS');
    }
    p.direction = direction;
    p.amount = amount;
  }
  if (normalizedType === 'TYPE_TEXT' && (typeof p.text !== 'string' || !p.text.trim() || p.text.length > 2000)) {
    throw new Error('INVALID_TEXT_PAYLOAD');
  }
  const serialized = JSON.stringify(p);
  if (serialized.length > 8192) throw new Error('PHONE_ACTION_PAYLOAD_TOO_LARGE');
  return { actionType: normalizedType, payload: p, serialized };
}

export type PhoneActionResultState='VERIFYING'|'SUCCESS'|'FAILED'|'TIMEOUT';
export function normalizePhoneActionResultState(value:unknown):PhoneActionResultState {
  if(typeof value!=='string') throw new Error('ACTION_RESULT_STATE_REQUIRED');
  const state=value.trim().toUpperCase();
  if(!['VERIFYING','SUCCESS','FAILED','TIMEOUT'].includes(state)) throw new Error('INVALID_ACTION_RESULT_STATE');
  return state as PhoneActionResultState;
}
