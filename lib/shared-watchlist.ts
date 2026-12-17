import { Pool } from 'pg';

let pool: Pool | undefined;
let schemaReady: Promise<void> | undefined;

function getPool() {
  if (!process.env.DATABASE_URL) return null;
  pool ||= new Pool({
    connectionString: process.env.DATABASE_URL,
    max: 3,
    ssl: process.env.NODE_ENV === 'production' ? { rejectUnauthorized: false } : undefined,
  });
  return pool;
}

async function ensureSchema(db: Pool) {
  schemaReady ||= db.query(`
    CREATE TABLE IF NOT EXISTS user_market_watchlist (
      user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      symbol TEXT NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY(user_id, symbol)
    );
    CREATE INDEX IF NOT EXISTS user_market_watchlist_created_idx
      ON user_market_watchlist(user_id, created_at ASC)
  `).then(() => undefined).catch((error) => {
    schemaReady = undefined;
    throw error;
  });
  await schemaReady;
}

async function database() {
  const db = getPool();
  if (!db) throw new Error('DATABASE_URL is not configured');
  await ensureSchema(db);
  return db;
}

export async function getUserCustomMarketSymbols(userId: string): Promise<string[]> {
  const db = await database();
  const result = await db.query<{ symbol: string }>(
    'SELECT symbol FROM user_market_watchlist WHERE user_id=$1 ORDER BY created_at ASC LIMIT 20',
    [userId]
  );
  return result.rows.map(row => row.symbol);
}

export async function addUserCustomMarketSymbol(userId: string, symbol: string): Promise<string[]> {
  const db = await database();
  const client = await db.connect();
  try {
    await client.query('BEGIN');
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1), hashtext($2))', [userId, 'user_market_watchlist_limit']);
    const existing = await client.query<{ count: string; present: boolean }>(
      'SELECT COUNT(*)::text AS count, COALESCE(BOOL_OR(symbol=$2),FALSE) AS present FROM user_market_watchlist WHERE user_id=$1',
      [userId, symbol]
    );
    if (Number(existing.rows[0]?.count || 0) >= 20 && !existing.rows[0]?.present) {
      throw new Error('The account watchlist is full (20 custom symbols). Remove an unused symbol before adding another.');
    }
    await client.query(
      'INSERT INTO user_market_watchlist(user_id,symbol) VALUES($1,$2) ON CONFLICT(user_id,symbol) DO NOTHING',
      [userId, symbol]
    );
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
  return getUserCustomMarketSymbols(userId);
}

export async function removeUserCustomMarketSymbol(userId: string, symbol: string): Promise<string[]> {
  const db = await database();
  await db.query('DELETE FROM user_market_watchlist WHERE user_id=$1 AND symbol=$2', [userId, symbol]);
  return getUserCustomMarketSymbols(userId);
}
