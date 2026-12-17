import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const library = readFileSync(new URL('../lib/shared-watchlist.ts', import.meta.url), 'utf8');
const route = readFileSync(new URL('../app/api/watchlist/route.ts', import.meta.url), 'utf8');

test('custom market watchlists are owned by individual account UUIDs', () => {
  assert.match(library, /CREATE TABLE IF NOT EXISTS user_market_watchlist/);
  assert.match(library, /user_id UUID NOT NULL REFERENCES users\(id\) ON DELETE CASCADE/);
  assert.match(library, /PRIMARY KEY\(user_id, symbol\)/);
  assert.match(library, /WHERE user_id=\$1/);
  assert.match(library, /DELETE FROM user_market_watchlist WHERE user_id=\$1 AND symbol=\$2/);
  assert.doesNotMatch(library, /shared_market_watchlist/);
});

test('watchlist API requires a valid account for reads and mutations', () => {
  assert.match(route, /export async function GET\(request: NextRequest\)/);
  assert.match(route, /export async function POST\(request: NextRequest\)/);
  assert.match(route, /export async function DELETE\(request: NextRequest\)/);
  assert.equal((route.match(/if \(!user\) return NextResponse\.json\(\{ ok: false, error: 'AUTH_REQUIRED'/g) || []).length, 3);
  assert.match(route, /getUserCustomMarketSymbols\(user\.id\)/);
  assert.match(route, /addUserCustomMarketSymbol\(user\.id, symbol\)/);
  assert.match(route, /removeUserCustomMarketSymbol\(user\.id, symbol\)/);
});
