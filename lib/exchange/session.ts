import { cookies } from 'next/headers';
import crypto from 'node:crypto';
import { getCurrentUser } from '@/lib/auth';
import { db, ensureExchangeSchema } from './db';

const ANONYMOUS_COOKIE = 'fli_exchange_session';
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
let migrationSchemaReady: Promise<void> | null = null;

async function migrateLegacySession(databaseUserId: string, legacyCookieValue: string) {
  if (!legacyCookieValue || legacyCookieValue === databaseUserId) return;
  await ensureExchangeSchema();
  const pool = db();
  migrationSchemaReady ||= pool.query(`CREATE TABLE IF NOT EXISTS exchange_identity_migrations (
    legacy_cookie_hash TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    migrated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  )`).then(() => undefined).catch((error) => { migrationSchemaReady = null; throw error; });
  await migrationSchemaReady;
  const legacyHash = crypto.createHash('sha256').update(legacyCookieValue).digest('hex');
  const existing = await pool.query('SELECT user_id FROM exchange_identity_migrations WHERE legacy_cookie_hash=$1 LIMIT 1', [legacyHash]);
  const mappedUserId = existing.rows[0]?.user_id;
  if (mappedUserId === databaseUserId) return;
  if (mappedUserId && mappedUserId !== databaseUserId) {
    throw new Error('Legacy exchange session is already linked to a different account; migration was blocked.');
  }
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    // Older releases stored the complete fli_session cookie value as user_id.
    // Once that signed cookie is validated, safely transfer its records to the real account UUID.
    // If the account already has an identically named exchange, preserve the legacy
    // connection under a deterministic name instead of leaving its orders/trades attached
    // to an exchange row that remains owned by the old cookie identity.
    await client.query(`UPDATE exchanges AS legacy
      SET user_id=$1,
          name=CASE WHEN EXISTS (
            SELECT 1 FROM exchanges current WHERE current.user_id=$1
              AND current.name=legacy.name
              AND current.environment=legacy.environment
              AND current.account_type=legacy.account_type
          ) THEN legacy.name || '-legacy-' || substring(md5(legacy.id::text) from 1 for 8)
          ELSE legacy.name END
      WHERE legacy.user_id=$2`, [databaseUserId, legacyCookieValue]);
    await client.query('UPDATE orders SET user_id=$1 WHERE user_id=$2', [databaseUserId, legacyCookieValue]);
    await client.query('UPDATE trades SET user_id=$1 WHERE user_id=$2', [databaseUserId, legacyCookieValue]);
    await client.query(`UPDATE trade_commands AS legacy SET user_id=$1 WHERE legacy.user_id=$2
      AND NOT EXISTS (SELECT 1 FROM trade_commands current WHERE current.user_id=$1 AND current.idempotency_key=legacy.idempotency_key)`, [databaseUserId, legacyCookieValue]);
    await client.query(`UPDATE trade_alerts AS legacy SET user_id=$1 WHERE legacy.user_id=$2
      AND NOT EXISTS (SELECT 1 FROM trade_alerts current WHERE current.user_id=$1 AND current.dedupe_key=legacy.dedupe_key)`, [databaseUserId, legacyCookieValue]);
    await client.query(`UPDATE risk_settings AS legacy SET user_id=$1 WHERE legacy.user_id=$2
      AND NOT EXISTS (SELECT 1 FROM risk_settings current WHERE current.user_id=$1)`, [databaseUserId, legacyCookieValue]);
    await client.query('UPDATE trading_profiles SET user_id=$1 WHERE user_id=$2', [databaseUserId, legacyCookieValue]);
    await client.query('UPDATE audit_logs SET user_id=$1 WHERE user_id=$2', [databaseUserId, legacyCookieValue]);

    // Preserve legacy demo-wallet funds and ledger history when an anonymous browser
    // identity is first linked to a real account. Merge rather than discard either side.
    const demoAccountsTable = await client.query("SELECT to_regclass('public.demo_accounts') AS table_name");
    if (demoAccountsTable.rows[0]?.table_name) {
      const legacyAccount = await client.query('SELECT balance,total_funded,next_funding_at FROM demo_accounts WHERE user_id=$1 FOR UPDATE', [legacyCookieValue]);
      if (legacyAccount.rows[0]) {
        const currentAccount = await client.query('SELECT user_id FROM demo_accounts WHERE user_id=$1 FOR UPDATE', [databaseUserId]);
        if (currentAccount.rows[0]) {
          await client.query(`UPDATE demo_accounts current SET
            balance=current.balance+legacy.balance,
            total_funded=current.total_funded+legacy.total_funded,
            next_funding_at=LEAST(current.next_funding_at,legacy.next_funding_at),
            updated_at=NOW()
            FROM demo_accounts legacy
            WHERE current.user_id=$1 AND legacy.user_id=$2`, [databaseUserId, legacyCookieValue]);
          await client.query('DELETE FROM demo_accounts WHERE user_id=$1', [legacyCookieValue]);
        } else {
          await client.query('UPDATE demo_accounts SET user_id=$1,updated_at=NOW() WHERE user_id=$2', [databaseUserId, legacyCookieValue]);
        }
      }
    }
    const demoLedgerTable = await client.query("SELECT to_regclass('public.demo_ledger') AS table_name");
    if (demoLedgerTable.rows[0]?.table_name) {
      await client.query('UPDATE demo_ledger SET user_id=$1 WHERE user_id=$2', [databaseUserId, legacyCookieValue]);
    }

    await client.query('INSERT INTO exchange_identity_migrations(legacy_cookie_hash,user_id) VALUES($1,$2) ON CONFLICT(legacy_cookie_hash) DO UPDATE SET user_id=EXCLUDED.user_id,migrated_at=NOW()', [legacyHash, databaseUserId]);
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

export async function getSessionUserId() {
  const jar = await cookies();
  const cookieHeader = jar.getAll().map(cookie => `${cookie.name}=${cookie.value}`).join('; ');
  const legacyCookieValue = jar.get('fli_session')?.value || '';
  const anonymousCookieValue = jar.get(ANONYMOUS_COOKIE)?.value || '';

  let user: Awaited<ReturnType<typeof getCurrentUser>> = null;
  try {
    user = await getCurrentUser(cookieHeader);
  } catch {
    // Invalid/expired auth cookies do not become exchange identities.
  }
  if (user) {
    if (legacyCookieValue) await migrateLegacySession(user.id, legacyCookieValue);
    if (UUID_PATTERN.test(anonymousCookieValue)) await migrateLegacySession(user.id, anonymousCookieValue);
    return user.id;
  }

  // Private exchange, order, trade and risk data must never be attached to an
  // anonymous browser identity. Authenticated requests use the stable users.id UUID.
  throw new Error('AUTH_REQUIRED');
}
