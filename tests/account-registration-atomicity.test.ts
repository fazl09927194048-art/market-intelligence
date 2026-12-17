import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const auth = readFileSync(new URL('../lib/auth.ts', import.meta.url), 'utf8');
const registrationRoute = readFileSync(new URL('../app/api/auth/register/route.ts', import.meta.url), 'utf8');

test('account registration and first session are committed atomically', () => {
  const start = auth.indexOf('export async function registerUserWithSession');
  const end = auth.indexOf('export async function loginUser', start);
  assert.ok(start >= 0 && end > start, 'atomic registration function must exist');
  const implementation = auth.slice(start, end);
  assert.match(implementation, /await client\.query\('BEGIN'\)/);
  assert.match(implementation, /INSERT INTO users/);
  assert.match(implementation, /INSERT INTO auth_sessions/);
  assert.match(implementation, /await client\.query\('COMMIT'\)/);
  assert.match(implementation, /await client\.query\('ROLLBACK'\)/);
  assert.match(implementation, /AUTH_SECRET/);
});

test('registration route never creates a user before a separate login attempt', () => {
  assert.match(registrationRoute, /registerUserWithSession/);
  assert.match(registrationRoute, /sessionCookie\(registration\.token, registration\.expires\)/);
  assert.doesNotMatch(registrationRoute, /registerUser\(|loginUser\(/);
});
