import { Pool } from 'pg';
import { createTotpSecret, encryptTotpSecret, decryptTotpSecret, createRecoveryCodes, hashRecoveryCode, matchTotpStep } from '@/lib/totp';
import { createHash, createHmac, randomBytes, randomInt, scrypt as scryptCb, timingSafeEqual } from 'crypto';
import { promisify } from 'util';

const scrypt = promisify(scryptCb) as unknown as (
  password: string,
  salt: string,
  keylen: number,
  options?: { N?: number; r?: number; p?: number; maxmem?: number }
) => Promise<Buffer>;
const SESSION_COOKIE = 'fli_session';
const SESSION_DAYS = 30;
let pool: Pool | null = null;
let schemaReady = false;

function db() {
  if (!process.env.DATABASE_URL) return null;
  if (!pool) pool = new Pool({
    connectionString: process.env.DATABASE_URL,
    max: 5,
    idleTimeoutMillis: 30000,
    connectionTimeoutMillis: 5000,
    allowExitOnIdle: true,
    ssl: process.env.DATABASE_SSL === 'false' ? false : { rejectUnauthorized: false }
  });
  return pool;
}

async function ensureAuthSchema(database: Pool) {
  if (schemaReady) return;
  await database.query(`
    CREATE TABLE IF NOT EXISTS users (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      name TEXT NOT NULL,
      email TEXT,
      phone TEXT,
      password_hash TEXT NOT NULL,
      email_verified BOOLEAN NOT NULL DEFAULT FALSE,
      phone_verified BOOLEAN NOT NULL DEFAULT FALSE,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      last_login_at TIMESTAMPTZ
    );
    ALTER TABLE users ALTER COLUMN email DROP NOT NULL;
    ALTER TABLE users ADD COLUMN IF NOT EXISTS account_token_hash TEXT;
    ALTER TABLE users ADD COLUMN IF NOT EXISTS account_token_hint TEXT;
    CREATE UNIQUE INDEX IF NOT EXISTS users_email_lower_uidx ON users (LOWER(email)) WHERE email IS NOT NULL;
    CREATE UNIQUE INDEX IF NOT EXISTS users_account_token_hash_uidx ON users (account_token_hash) WHERE account_token_hash IS NOT NULL;
    ALTER TABLE users ALTER COLUMN phone DROP NOT NULL;
    CREATE UNIQUE INDEX IF NOT EXISTS users_phone_uidx ON users (phone);
    CREATE TABLE IF NOT EXISTS auth_sessions (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      token_hash TEXT NOT NULL UNIQUE,
      expires_at TIMESTAMPTZ NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      last_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      ip TEXT,
      user_agent TEXT
    );
    CREATE INDEX IF NOT EXISTS auth_sessions_user_idx ON auth_sessions(user_id);
    CREATE INDEX IF NOT EXISTS auth_sessions_expiry_idx ON auth_sessions(expires_at);
    CREATE TABLE IF NOT EXISTS auth_security_events (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      event_type TEXT NOT NULL,
      summary TEXT NOT NULL,
      ip TEXT,
      user_agent TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS auth_security_events_user_created_idx ON auth_security_events(user_id,created_at DESC);

    CREATE TABLE IF NOT EXISTS auth_login_attempts (
      bucket_key TEXT PRIMARY KEY,
      failures INTEGER NOT NULL DEFAULT 0,
      window_started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      blocked_until TIMESTAMPTZ
    );
    CREATE INDEX IF NOT EXISTS auth_login_attempts_blocked_idx ON auth_login_attempts(blocked_until);
    ALTER TABLE users ADD COLUMN IF NOT EXISTS totp_enabled BOOLEAN NOT NULL DEFAULT FALSE;
    ALTER TABLE users ADD COLUMN IF NOT EXISTS totp_last_used_step BIGINT;
    ALTER TABLE users ADD COLUMN IF NOT EXISTS totp_secret_encrypted TEXT;
    ALTER TABLE users ADD COLUMN IF NOT EXISTS totp_pending_secret_encrypted TEXT;
    ALTER TABLE users ADD COLUMN IF NOT EXISTS totp_pending_expires_at TIMESTAMPTZ;
    ALTER TABLE users ADD COLUMN IF NOT EXISTS totp_pending_attempts INTEGER NOT NULL DEFAULT 0;
    CREATE TABLE IF NOT EXISTS auth_recovery_codes (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      code_hash TEXT NOT NULL,
      used_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE UNIQUE INDEX IF NOT EXISTS auth_recovery_codes_user_hash_uidx ON auth_recovery_codes(user_id,code_hash);
    CREATE TABLE IF NOT EXISTS auth_login_challenges (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      challenge_hash TEXT NOT NULL UNIQUE,
      expires_at TIMESTAMPTZ NOT NULL,
      attempts INTEGER NOT NULL DEFAULT 0,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS auth_login_challenges_expiry_idx ON auth_login_challenges(expires_at);
    CREATE TABLE IF NOT EXISTS auth_verification_codes (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      channel TEXT NOT NULL CHECK (channel IN ('email','phone')),
      code_hash TEXT NOT NULL,
      expires_at TIMESTAMPTZ NOT NULL,
      attempts INTEGER NOT NULL DEFAULT 0,
      consumed_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE TABLE IF NOT EXISTS auth_verification_sends (
      user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      channel TEXT NOT NULL CHECK (channel IN ('email','phone')),
      last_sent_at TIMESTAMPTZ NOT NULL,
      PRIMARY KEY(user_id,channel)
    );
  `);
  schemaReady = true;
}

export type AuthUser = {
  id: string;
  name: string;
  email: string;
  accountTokenHint?: string | null;
  phone: string | null;
  emailVerified: boolean;
  phoneVerified: boolean;
  createdAt: string;
  lastLoginAt?: string | null;
};

function normalizeEmail(v: string) { return v.trim().toLowerCase(); }
function normalizePhone(v: string) {
  return v.trim().replace(/[\s().-]/g, '');
}
function validEmail(v: string) { return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v); }
function validPhone(v: string) { return /^\+?[0-9]{8,16}$/.test(v); }

const SCRYPT_V2 = { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };

async function hashPassword(password: string) {
  const salt = randomBytes(16).toString('hex');
  const key = (await scrypt(password, salt, 64, SCRYPT_V2)) as Buffer;
  return `scrypt-v2:${salt}:${key.toString('hex')}`;
}

async function verifyPassword(password: string, stored: string) {
  const [scheme, salt, hex] = stored.split(':');
  if (!['scrypt','scrypt-v2'].includes(scheme) || !salt || !hex) return false;
  // Preserve compatibility with accounts created before the stronger work factor.
  const key = (await scrypt(password, salt, 64, scheme === 'scrypt-v2' ? SCRYPT_V2 : undefined)) as Buffer;
  const expected = Buffer.from(hex, 'hex');
  return expected.length === key.length && timingSafeEqual(expected, key);
}

function tokenHash(token: string) {
  return createHash('sha256').update(token).digest('hex');
}

function cookieSignature(token: string) {
  const secret = process.env.AUTH_SECRET;
  if (!secret) throw new Error('AUTH_SECRET is not configured');
  return createHmac('sha256', secret).update(token).digest('base64url');
}

export function sessionCookie(token: string, expires: Date) {
  const secure = process.env.NODE_ENV === 'production' ? '; Secure' : '';
  return `${SESSION_COOKIE}=${token}.${cookieSignature(token)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${Math.max(0, Math.floor((expires.getTime()-Date.now())/1000))}${secure}`;
}

export function clearSessionCookie() {
  const secure = process.env.NODE_ENV === 'production' ? '; Secure' : '';
  return `${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secure}`;
}

export function readSessionToken(cookieHeader: string | null) {
  if (!cookieHeader) return null;
  const part = cookieHeader.split(';').map(x => x.trim()).find(x => x.startsWith(SESSION_COOKIE+'='));
  if (!part) return null;
  const raw = part.slice(SESSION_COOKIE.length + 1);
  const dot = raw.lastIndexOf('.');
  if (dot <= 0) return null;
  const token = raw.slice(0, dot);
  const signature = raw.slice(dot + 1);
  const expected = cookieSignature(token);
  if (signature.length !== expected.length) return null;
  try {
    if (!timingSafeEqual(Buffer.from(signature), Buffer.from(expected))) return null;
  } catch { return null; }
  return token;
}

async function userFromRow(row: any): Promise<AuthUser> {
  return {
    id: String(row.id),
    name: String(row.name),
    email: row.email ? String(row.email) : '',
    accountTokenHint: row.account_token_hint ? String(row.account_token_hint) : null,
    phone: row.phone ? String(row.phone) : null,
    emailVerified: Boolean(row.email_verified),
    phoneVerified: Boolean(row.phone_verified),
    createdAt: new Date(row.created_at).toISOString(),
    lastLoginAt: row.last_login_at ? new Date(row.last_login_at).toISOString() : null
  };
}

function createAccountToken() {
  // 250 decimal digits = ~830 bits of entropy. Each digit comes from the
  // operating system CSPRNG; no Math.random or predictable identifiers.
  return Array.from({ length: 250 }, () => String(randomInt(0, 10))).join('');
}

export async function registerUser(input: {name:string; password:string}) {
  const database = db();
  if (!database) throw new Error('Database is not configured');
  await ensureAuthSchema(database);
  const name = input.name.trim().replace(/\s+/g, ' ');
  if (name.length < 2 || name.length > 80) throw new Error('نام باید بین ۲ تا ۸۰ کاراکتر باشد');
  if (typeof input.password !== 'string' || input.password.length < 10 || input.password.length > 128) {
    throw new Error('رمز عبور باید حداقل ۱۰ و حداکثر ۱۲۸ کاراکتر باشد');
  }
  const accountToken = createAccountToken();
  const accountTokenHash = tokenHash(accountToken);
  const passwordHash = await hashPassword(input.password);
  const { rows } = await database.query(
    `INSERT INTO users(name,email,phone,password_hash,account_token_hash,account_token_hint)
     VALUES($1,NULL,NULL,$2,$3,$4)
     RETURNING id,name,email,phone,account_token_hint,email_verified,phone_verified,created_at,last_login_at`,
    [name,passwordHash,accountTokenHash,accountToken.slice(-6)]
  );
  return { user: await userFromRow(rows[0]), accountToken };
}

export async function loginUser(identifier: string, password: string, meta?: {ip?:string; userAgent?:string}) {
  const database = db();
  if (!database) throw new Error('Database is not configured');
  await ensureAuthSchema(database);
  if (typeof password !== 'string' || password.length < 1 || password.length > 128) throw new Error('اطلاعات ورود نادرست است');
  const isAccountToken = /^\d{250}$/.test(identifier);
  const normalized = isAccountToken ? tokenHash(identifier) : (identifier.includes('@') ? normalizeEmail(identifier) : normalizePhone(identifier));
  const { rows } = await database.query(
    `SELECT id,name,email,phone,account_token_hint,password_hash,email_verified,phone_verified,created_at,last_login_at,totp_enabled
     FROM users
     WHERE (account_token_hash IS NOT NULL AND account_token_hash=$1)
        OR ($2=FALSE AND (LOWER(email)=LOWER($3) OR (phone IS NOT NULL AND phone=$3)))
     LIMIT 1`, [normalized,isAccountToken,normalized]
  );
  const row = rows[0];
  if (!row || !(await verifyPassword(password, row.password_hash))) throw new Error('اطلاعات ورود نادرست است');
  if (row.totp_enabled) {
    const challenge = randomBytes(32).toString('base64url');
    await database.query(
      `INSERT INTO auth_login_challenges(user_id,challenge_hash,expires_at) VALUES($1,$2,NOW()+INTERVAL '5 minutes')`,
      [row.id,tokenHash(challenge)]
    );
    await database.query(
      `DELETE FROM auth_login_challenges WHERE user_id=$1 AND id NOT IN
       (SELECT id FROM auth_login_challenges WHERE user_id=$1 ORDER BY created_at DESC LIMIT 3)`,[row.id]
    );
    return { challengeRequired:true as const, challengeToken:challenge, expiresIn:300 };
  }
  return createAuthenticatedSession(database,row,meta);
}

async function createAuthenticatedSession(database:Pool,row:any,meta?:{ip?:string;userAgent?:string}) {
  await database.query('UPDATE users SET last_login_at=NOW(),updated_at=NOW() WHERE id=$1',[row.id]);
  const token=randomBytes(32).toString('base64url');
  const expires=new Date(Date.now()+SESSION_DAYS*86400000);
  const safeIp=meta?.ip?.slice(0,128)||null;
  const safeAgent=meta?.userAgent?.slice(0,512)||null;
  // IP-only changes are not flagged: mobile networks commonly rotate addresses.
  let isNewAgent=false;
  if(safeAgent) {
    const known=await database.query(
      'SELECT 1 FROM auth_sessions WHERE user_id=$1 AND user_agent=$2 LIMIT 1',[row.id,safeAgent]
    );
    isNewAgent=known.rowCount===0;
  }
  await database.query(
    `INSERT INTO auth_sessions(user_id,token_hash,expires_at,ip,user_agent) VALUES($1,$2,$3,$4,$5)`,
    [row.id,tokenHash(token),expires,safeIp,safeAgent]
  );
  // Record only after the session exists, so a failed session insert cannot
  // leave a misleading "new device" security event.
  if(isNewAgent && safeAgent) {
    await database.query(
      `INSERT INTO auth_security_events(user_id,event_type,summary,ip,user_agent)
       VALUES($1,'new_device','ورود از مرورگر یا دستگاهی که قبلاً برای این حساب ثبت نشده است',$2,$3)`,
      [row.id,safeIp,safeAgent]
    );
  }
  await database.query(
    `DELETE FROM auth_sessions WHERE id IN (SELECT id FROM auth_sessions WHERE user_id=$1 ORDER BY last_seen_at DESC OFFSET 10)`,
    [row.id]
  );
  return {user:await userFromRow({...row,last_login_at:new Date()}),token,expires,challengeRequired:false as const};
}

export async function completeTwoFactorLogin(challengeToken:string,code:string,meta?:{ip?:string;userAgent?:string}) {
  const database=db(); if(!database) throw new Error('Database is not configured'); await ensureAuthSchema(database);
  if(typeof challengeToken!=='string'||challengeToken.length<32||challengeToken.length>128) throw new Error('ورود دومرحله‌ای معتبر نیست');
  if(typeof code!=='string'||code.length>32) throw new Error('کد تأیید نامعتبر است');
  const client=await database.connect();
  try {
    await client.query('BEGIN');
    const {rows}=await client.query(
      `SELECT c.id,c.user_id,c.expires_at,c.attempts,u.id AS uid,u.name,u.email,u.phone,u.account_token_hint,u.email_verified,u.phone_verified,u.created_at,u.password_hash,u.totp_enabled,u.totp_secret_encrypted
       FROM auth_login_challenges c JOIN users u ON u.id=c.user_id
       WHERE c.challenge_hash=$1 FOR UPDATE OF c`,[tokenHash(challengeToken)]
    );
    const row=rows[0];
    if(!row||new Date(row.expires_at).getTime()<=Date.now()||Number(row.attempts)>=5||!row.totp_enabled) throw new Error('درخواست ورود منقضی یا نامعتبر است');
    let valid=false;
    if(/^\d{6}$/.test(code)&&row.totp_secret_encrypted) {
      const step=matchTotpStep(decryptTotpSecret(row.totp_secret_encrypted),code);
      if(step!==null) {
        const consumed=await client.query(
          `UPDATE users SET totp_last_used_step=$1 WHERE id=$2 AND (totp_last_used_step IS NULL OR totp_last_used_step<$1)`,
          [step,row.user_id]
        );
        valid=(consumed.rowCount||0)===1;
      }
    } else {
      const digest=hashRecoveryCode(code);
      const recovery=await client.query(
        `SELECT id FROM auth_recovery_codes WHERE user_id=$1 AND code_hash=$2 AND used_at IS NULL FOR UPDATE`,[row.user_id,digest]
      );
      if(recovery.rows[0]) {
        await client.query('UPDATE auth_recovery_codes SET used_at=NOW() WHERE id=$1',[recovery.rows[0].id]);
        valid=true;
      }
    }
    if(!valid) {
      await client.query('UPDATE auth_login_challenges SET attempts=attempts+1 WHERE id=$1',[row.id]);
      await client.query('COMMIT');
      throw new Error('کد Authenticator یا بازیابی نادرست است');
    }
    await client.query('DELETE FROM auth_login_challenges WHERE id=$1',[row.id]);
    const session=await createAuthenticatedSession(client as unknown as Pool,{...row,id:row.user_id},meta);
    await client.query('COMMIT');
    return session;
  } catch(error) {
    await client.query('ROLLBACK').catch(()=>undefined);
    throw error;
  } finally { client.release(); }
}

export async function startTwoFactorSetup(userId:string) {
  const database=db(); if(!database) throw new Error('Database is not configured'); await ensureAuthSchema(database);
  const secret=createTotpSecret();
  const encrypted=encryptTotpSecret(secret);
  const updated=await database.query(
    `UPDATE users SET totp_pending_secret_encrypted=$1,totp_pending_expires_at=NOW()+INTERVAL '10 minutes',totp_pending_attempts=0 WHERE id=$2 AND totp_enabled=FALSE RETURNING id`,
    [encrypted,userId]
  );
  if((updated.rowCount||0)!==1) throw new Error('حساب پیدا نشد یا احراز هویت دومرحله‌ای از قبل فعال است');
  const {rows}=await database.query('SELECT name FROM users WHERE id=$1',[userId]);
  if(!rows[0]) throw new Error('حساب پیدا نشد');
  const label=encodeURIComponent('DRO:'+String(rows[0].name));
  const issuer=encodeURIComponent('DRO');
  const uri='otpauth://totp/'+label+'?secret='+secret+'&issuer='+issuer+'&algorithm=SHA1&digits=6&period=30';
  return {secret,otpauthUri:uri,expiresIn:600};
}

export async function enableTwoFactor(userId:string,code:string) {
  const database=db(); if(!database) throw new Error('Database is not configured'); await ensureAuthSchema(database);
  const client=await database.connect();
  try {
    await client.query('BEGIN');
    const {rows}=await client.query(
      `SELECT totp_pending_secret_encrypted,totp_pending_expires_at,totp_enabled,totp_pending_attempts FROM users WHERE id=$1 FOR UPDATE`,[userId]
    );
    const row=rows[0];
    if(!row||row.totp_enabled||!row.totp_pending_secret_encrypted||!row.totp_pending_expires_at||new Date(row.totp_pending_expires_at).getTime()<=Date.now()||Number(row.totp_pending_attempts)>=5)
      throw new Error('فرایند راه‌اندازی Authenticator منقضی شده است؛ دوباره شروع کن');
    const step=matchTotpStep(decryptTotpSecret(row.totp_pending_secret_encrypted),code);
    if(step===null) {
      await client.query('UPDATE users SET totp_pending_attempts=totp_pending_attempts+1 WHERE id=$1',[userId]);
      await client.query('COMMIT');
      throw new Error('کد Authenticator نادرست است؛ پس از ۵ تلاش ناموفق باید راه‌اندازی را از نو شروع کنی');
    }
    const codes=createRecoveryCodes(10);
    await client.query(
      `UPDATE users SET totp_enabled=TRUE,totp_secret_encrypted=totp_pending_secret_encrypted,totp_last_used_step=$1,totp_pending_secret_encrypted=NULL,totp_pending_expires_at=NULL,totp_pending_attempts=0,updated_at=NOW() WHERE id=$2`,[step,userId]
    );
    await client.query('DELETE FROM auth_recovery_codes WHERE user_id=$1',[userId]);
    for(const recoveryCode of codes) await client.query(
      'INSERT INTO auth_recovery_codes(user_id,code_hash) VALUES($1,$2)',[userId,hashRecoveryCode(recoveryCode)]
    );
    // Force every device to re-authenticate with the newly enabled second factor.
    await client.query('DELETE FROM auth_sessions WHERE user_id=$1',[userId]);
    await client.query('DELETE FROM auth_login_challenges WHERE user_id=$1',[userId]);
    await client.query('COMMIT');
    return codes;
  } catch(error) {
    await client.query('ROLLBACK').catch(()=>undefined);
    throw error;
  } finally { client.release(); }
}

export async function disableTwoFactor(userId:string,password:string,code:string) {
  const database=db(); if(!database) throw new Error('Database is not configured'); await ensureAuthSchema(database);
  const client=await database.connect();
  try {
    await client.query('BEGIN');
    const {rows}=await client.query('SELECT password_hash,totp_enabled,totp_secret_encrypted,totp_last_used_step FROM users WHERE id=$1 FOR UPDATE',[userId]);
    const row=rows[0];
    if(!row||!(await verifyPassword(password,row.password_hash))) throw new Error('رمز عبور نادرست است');
    const disableStep=row?.totp_secret_encrypted?matchTotpStep(decryptTotpSecret(row.totp_secret_encrypted),code):null;
    if(!row?.totp_enabled||disableStep===null||(row.totp_last_used_step!==null&&row.totp_last_used_step!==undefined&&disableStep<=Number(row.totp_last_used_step)))
      throw new Error('برای غیرفعال‌سازی، یک کد جدید و معتبر Authenticator لازم است');
    await client.query(
      `UPDATE users SET totp_enabled=FALSE,totp_secret_encrypted=NULL,totp_last_used_step=NULL,totp_pending_secret_encrypted=NULL,totp_pending_expires_at=NULL,totp_pending_attempts=0,updated_at=NOW() WHERE id=$1`,[userId]
    );
    await client.query('DELETE FROM auth_recovery_codes WHERE user_id=$1',[userId]);
    await client.query('DELETE FROM auth_login_challenges WHERE user_id=$1',[userId]);
    await client.query('DELETE FROM auth_sessions WHERE user_id=$1',[userId]);
    await client.query('COMMIT');
  } catch(error) {
    await client.query('ROLLBACK').catch(()=>undefined);
    throw error;
  } finally { client.release(); }
}

export async function regenerateRecoveryCodes(userId:string,password:string,code:string) {
  const database=db(); if(!database) throw new Error('Database is not configured'); await ensureAuthSchema(database);
  if(typeof password!=='string'||password.length<1||password.length>128) throw new Error('رمز عبور نادرست است');
  if(typeof code!=='string'||!/^\d{6}$/.test(code)) throw new Error('کد Authenticator باید ۶ رقمی باشد');
  const client=await database.connect();
  try {
    await client.query('BEGIN');
    const {rows}=await client.query(
      'SELECT password_hash,totp_enabled,totp_secret_encrypted,totp_last_used_step FROM users WHERE id=$1 FOR UPDATE',[userId]
    );
    const row=rows[0];
    if(!row||!(await verifyPassword(password,row.password_hash))) throw new Error('رمز عبور نادرست است');
    if(!row.totp_enabled||!row.totp_secret_encrypted) throw new Error('احراز هویت دومرحله‌ای فعال نیست');
    const step=matchTotpStep(decryptTotpSecret(row.totp_secret_encrypted),code);
    if(step===null||(row.totp_last_used_step!==null&&row.totp_last_used_step!==undefined&&step<=Number(row.totp_last_used_step)))
      throw new Error('کد Authenticator نامعتبر یا قبلاً استفاده‌شده است');
    const codes=createRecoveryCodes(10);
    await client.query('DELETE FROM auth_recovery_codes WHERE user_id=$1',[userId]);
    for(const recoveryCode of codes) await client.query(
      'INSERT INTO auth_recovery_codes(user_id,code_hash) VALUES($1,$2)',[userId,hashRecoveryCode(recoveryCode)]
    );
    await client.query('UPDATE users SET totp_last_used_step=$1,updated_at=NOW() WHERE id=$2',[step,userId]);
    await client.query('COMMIT');
    return codes;
  } catch(error) {
    await client.query('ROLLBACK').catch(()=>undefined);
    throw error;
  } finally { client.release(); }
}

export async function getTwoFactorStatus(userId:string) {
  const database=db(); if(!database) throw new Error('Database is not configured'); await ensureAuthSchema(database);
  const {rows}=await database.query(
    `SELECT u.totp_enabled,(SELECT COUNT(*)::int FROM auth_recovery_codes r WHERE r.user_id=u.id AND r.used_at IS NULL) AS recovery_codes_remaining FROM users u WHERE u.id=$1`,[userId]
  );
  if(!rows[0]) throw new Error('حساب پیدا نشد');
  return {enabled:Boolean(rows[0].totp_enabled),recoveryCodesRemaining:Number(rows[0].recovery_codes_remaining)};
}

export async function getCurrentUser(cookieHeader: string | null) {
  const database = db();
  const token = readSessionToken(cookieHeader);
  if (database) await ensureAuthSchema(database);
  if (!database || !token) return null;
  const { rows } = await database.query(
    `SELECT u.id,u.name,u.email,u.phone,u.account_token_hint,u.email_verified,u.phone_verified,u.created_at,u.last_login_at
     FROM auth_sessions s JOIN users u ON u.id=s.user_id
     WHERE s.token_hash=$1 AND s.expires_at>NOW() LIMIT 1`, [tokenHash(token)]
  );
  if (!rows[0]) return null;
  await database.query('UPDATE auth_sessions SET last_seen_at=NOW() WHERE token_hash=$1', [tokenHash(token)]).catch(()=>{});
  return userFromRow(rows[0]);
}

export async function logoutUser(cookieHeader: string | null) {
  const database = db();
  const token = readSessionToken(cookieHeader);
  if (database && token) await database.query('DELETE FROM auth_sessions WHERE token_hash=$1',[tokenHash(token)]);
}

export function authCookieName() { return SESSION_COOKIE; }

function verificationCodeHash(code: string) {
  const secret = process.env.AUTH_SECRET;
  if (!secret) throw new Error('AUTH_SECRET is not configured');
  return createHmac('sha256', secret).update(code).digest('hex');
}
function newVerificationCode() { return String(randomInt(100000, 1000000)); }
export async function reserveVerificationSend(userId:string,channel:'email'|'phone') {
  const database=db(); if(!database) throw new Error('Database is not configured'); await ensureAuthSchema(database);
  const client=await database.connect();
  try {
    await client.query('BEGIN');
    // Serialize send reservations per user/channel across all application workers.
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1),hashtext($2))',[userId,channel]);
    const latest=await client.query(
      `SELECT last_sent_at FROM auth_verification_sends WHERE user_id=$1 AND channel=$2 FOR UPDATE`,
      [userId,channel]
    );
    if(latest.rows[0] && Date.now()-new Date(latest.rows[0].last_sent_at).getTime()<60000) {
      throw new Error('لطفاً برای ارسال کد جدید ۶۰ ثانیه صبر کنید');
    }
    await client.query(
      `INSERT INTO auth_verification_sends(user_id,channel,last_sent_at) VALUES($1,$2,NOW())
       ON CONFLICT(user_id,channel) DO UPDATE SET last_sent_at=EXCLUDED.last_sent_at`,
      [userId,channel]
    );
    await client.query('COMMIT');
  } catch(error) {
    await client.query('ROLLBACK').catch(()=>undefined);
    throw error;
  } finally {
    client.release();
  }
}

export async function createVerificationCode(userId: string, channel: 'email'|'phone') {
  const database=db(); if(!database) throw new Error('Database is not configured'); await ensureAuthSchema(database);
  await reserveVerificationSend(userId,channel);
  const code=newVerificationCode(), expires=new Date(Date.now()+10*60*1000);
  await database.query(
    `UPDATE auth_verification_codes SET consumed_at=NOW() WHERE user_id=$1 AND channel=$2 AND consumed_at IS NULL`,
    [userId,channel]
  );
  await database.query(
    `INSERT INTO auth_verification_codes(user_id,channel,code_hash,expires_at) VALUES($1,$2,$3,$4)`,
    [userId,channel,verificationCodeHash(code),expires]
  );
  return {code,expires};
}
export async function verifyVerificationCode(userId:string, channel:'email'|'phone', code:string) {
  const database=db(); if(!database) throw new Error('Database is not configured'); await ensureAuthSchema(database);
  if(!/^\d{6}$/.test(code)) throw new Error('کد تأیید باید ۶ رقمی باشد');
  const client=await database.connect();
  let committed=false;
  try {
    await client.query('BEGIN');
    const {rows}=await client.query(
      `SELECT id,code_hash,expires_at,attempts FROM auth_verification_codes
       WHERE user_id=$1 AND channel=$2 AND consumed_at IS NULL
       ORDER BY created_at DESC LIMIT 1 FOR UPDATE`,
      [userId,channel]
    );
    const row=rows[0];
    if(!row) throw new Error('کد تأیید یافت نشد');
    if(new Date(row.expires_at).getTime()<=Date.now()) throw new Error('کد تأیید منقضی شده است');
    if(Number(row.attempts)>=5) throw new Error('تعداد تلاش‌ها تمام شده است');
    const candidateHash=Buffer.from(verificationCodeHash(code),'hex');
    const storedHash=Buffer.from(String(row.code_hash),'hex');
    const matches=candidateHash.length===storedHash.length&&timingSafeEqual(candidateHash,storedHash);
    if(!matches) {
      await client.query('UPDATE auth_verification_codes SET attempts=attempts+1 WHERE id=$1',[row.id]);
      await client.query('COMMIT');
      committed=true;
      throw new Error('کد تأیید نادرست است');
    }
    await client.query('UPDATE auth_verification_codes SET consumed_at=NOW() WHERE id=$1',[row.id]);
    const verifiedColumn = channel==='email' ? 'email_verified' : 'phone_verified';
    await client.query(`UPDATE users SET ${verifiedColumn}=TRUE,updated_at=NOW() WHERE id=$1`,[userId]);
    await client.query('COMMIT');
    committed=true;
    return true;
  } catch(error) {
    if(!committed) await client.query('ROLLBACK').catch(()=>undefined);
    throw error;
  } finally {
    client.release();
  }
}
export async function findUserForVerification(identifier:string) {
  const database=db(); if(!database) throw new Error('Database is not configured'); await ensureAuthSchema(database);
  const normalized=identifier.includes('@')?normalizeEmail(identifier):normalizePhone(identifier);
  const {rows}=await database.query(`SELECT id,name,email,phone,email_verified,phone_verified,created_at,last_login_at FROM users WHERE LOWER(email)=LOWER($1) OR phone=$1 LIMIT 1`,[normalized]);
  return rows[0]?userFromRow(rows[0]):null;
}

export async function changeUserPassword(userId:string,currentPassword:string,newPassword:string) {
  const database=db(); if(!database) throw new Error('Database is not configured'); await ensureAuthSchema(database);
  if(typeof newPassword!=='string'||newPassword.length<10||newPassword.length>128) throw new Error('رمز جدید باید حداقل ۱۰ و حداکثر ۱۲۸ کاراکتر باشد');
  const hash=await hashPassword(newPassword);
  const client=await database.connect();
  try {
    await client.query('BEGIN');
    const {rows}=await client.query('SELECT password_hash FROM users WHERE id=$1 FOR UPDATE',[userId]);
    if(!rows[0]||!(await verifyPassword(currentPassword,rows[0].password_hash))) throw new Error('رمز فعلی نادرست است');
    await client.query('UPDATE users SET password_hash=$1,updated_at=NOW() WHERE id=$2',[hash,userId]);
    await client.query('DELETE FROM auth_sessions WHERE user_id=$1',[userId]);
    // Pending challenges were issued using the old password; revoke them atomically.
    await client.query('DELETE FROM auth_login_challenges WHERE user_id=$1',[userId]);
    await client.query('COMMIT');
  } catch(error) {
    await client.query('ROLLBACK').catch(()=>undefined);
    throw error;
  } finally { client.release(); }
}
export async function rotateUserAccountToken(userId:string,password:string) {
  const database=db(); if(!database) throw new Error('Database is not configured'); await ensureAuthSchema(database);
  const accountToken=createAccountToken();
  const client=await database.connect();
  try {
    await client.query('BEGIN');
    const {rows}=await client.query('SELECT password_hash FROM users WHERE id=$1 FOR UPDATE',[userId]);
    if(!rows[0]||!(await verifyPassword(password,rows[0].password_hash))) throw new Error('برای تعویض توکن، رمز عبور فعلی را درست وارد کن');
    await client.query('UPDATE users SET account_token_hash=$1,account_token_hint=$2,updated_at=NOW() WHERE id=$3',[tokenHash(accountToken),accountToken.slice(-6),userId]);
    await client.query('DELETE FROM auth_sessions WHERE user_id=$1',[userId]);
    // Invalidate challenges issued before the account token was rotated.
    await client.query('DELETE FROM auth_login_challenges WHERE user_id=$1',[userId]);
    await client.query('COMMIT');
    return accountToken;
  } catch(error) {
    await client.query('ROLLBACK').catch(()=>undefined);
    throw error;
  } finally { client.release(); }
}
export async function listUserSecurityEvents(userId:string) {
  const database=db(); if(!database) throw new Error('Database is not configured'); await ensureAuthSchema(database);
  const {rows}=await database.query(
    `SELECT id,event_type,summary,ip,user_agent,created_at
     FROM auth_security_events WHERE user_id=$1 ORDER BY created_at DESC LIMIT 30`,[userId]
  );
  return rows.map((row:any)=>({
    id:String(row.id),type:String(row.event_type),summary:String(row.summary),
    ip:row.ip?String(row.ip):null,userAgent:row.user_agent?String(row.user_agent):null,
    createdAt:new Date(row.created_at).toISOString()
  }));
}

export async function listUserSessions(userId:string,cookieHeader:string|null) {
  const database=db(); if(!database) throw new Error('Database is not configured'); await ensureAuthSchema(database);
  const currentToken=readSessionToken(cookieHeader);
  const currentHash=currentToken?tokenHash(currentToken):'';
  const {rows}=await database.query(
    `SELECT id,created_at,last_seen_at,expires_at,ip,user_agent,(token_hash=$2) AS is_current
     FROM auth_sessions WHERE user_id=$1 AND expires_at>NOW()
     ORDER BY last_seen_at DESC LIMIT 50`,
    [userId,currentHash]
  );
  return rows.map((row:any)=>({id:String(row.id),createdAt:new Date(row.created_at).toISOString(),lastSeenAt:new Date(row.last_seen_at).toISOString(),expiresAt:new Date(row.expires_at).toISOString(),ip:row.ip?String(row.ip):null,userAgent:row.user_agent?String(row.user_agent):null,isCurrent:Boolean(row.is_current)}));
}
export async function revokeUserSession(userId:string,sessionId:string,cookieHeader:string|null) {
  const database=db(); if(!database) throw new Error('Database is not configured'); await ensureAuthSchema(database);
  const currentToken=readSessionToken(cookieHeader);
  const currentHash=currentToken?tokenHash(currentToken):'';
  const result=await database.query(
    `DELETE FROM auth_sessions WHERE id=$1 AND user_id=$2 AND token_hash<>$3 RETURNING id`,
    [sessionId,userId,currentHash]
  );
  return (result.rowCount||0)>0;
}
export async function revokeOtherUserSessions(userId:string,cookieHeader:string|null) {
  const database=db(); if(!database) throw new Error('Database is not configured'); await ensureAuthSchema(database);
  const currentToken=readSessionToken(cookieHeader);
  const currentHash=currentToken?tokenHash(currentToken):'';
  const result=await database.query('DELETE FROM auth_sessions WHERE user_id=$1 AND token_hash<>$2',[userId,currentHash]);
  return result.rowCount||0;
}

function loginAttemptBuckets(identifier:string,ip:string|null) {
  const secret=process.env.AUTH_SECRET;
  if(!secret) throw new Error('AUTH_SECRET is not configured');
  const normalized=/^\d{250}$/.test(identifier)?tokenHash(identifier):(identifier.includes('@')?normalizeEmail(identifier):normalizePhone(identifier));
  const keyed=(scope:string,value:string)=>createHmac('sha256',secret).update('dro-login-attempt-v2\0').update(scope).update('\0').update(value).digest('hex');
  const buckets=[{key:keyed('identifier',normalized),limit:10}];
  // Never trust client-supplied forwarding headers unless the deployment proxy
  // is explicitly configured to overwrite them and TRUST_PROXY_HEADERS=true.
  if(ip) buckets.push({key:keyed('ip',ip.slice(0,128)),limit:30});
  return buckets;
}
export async function isLoginTemporarilyBlocked(identifier:string,ip:string|null) {
  const database=db(); if(!database) throw new Error('Database is not configured'); await ensureAuthSchema(database);
  const buckets=loginAttemptBuckets(identifier,ip);
  const {rows}=await database.query(
    'SELECT bucket_key,blocked_until FROM auth_login_attempts WHERE bucket_key=ANY($1::text[])',
    [buckets.map(x=>x.key)]
  );
  const now=Date.now();
  return rows.reduce((max,row)=>{
    const until=row.blocked_until?new Date(row.blocked_until).getTime():0;
    return until>now?Math.max(max,Math.ceil((until-now)/1000)):max;
  },0);
}
export async function recordFailedLogin(identifier:string,ip:string|null) {
  const database=db(); if(!database) throw new Error('Database is not configured'); await ensureAuthSchema(database);
  await database.query("DELETE FROM auth_login_attempts WHERE window_started_at < NOW()-INTERVAL '1 day'");
  const results=[];
  for(const bucket of loginAttemptBuckets(identifier,ip)) {
    const {rows}=await database.query(
      `INSERT INTO auth_login_attempts(bucket_key,failures,window_started_at,blocked_until)
       VALUES($1,1,NOW(),NULL)
       ON CONFLICT(bucket_key) DO UPDATE SET
         failures=CASE WHEN auth_login_attempts.window_started_at < NOW()-INTERVAL '15 minutes' THEN 1 ELSE auth_login_attempts.failures+1 END,
         window_started_at=CASE WHEN auth_login_attempts.window_started_at < NOW()-INTERVAL '15 minutes' THEN NOW() ELSE auth_login_attempts.window_started_at END,
         blocked_until=CASE
           WHEN (CASE WHEN auth_login_attempts.window_started_at < NOW()-INTERVAL '15 minutes' THEN 1 ELSE auth_login_attempts.failures+1 END)>=$2
           THEN NOW()+INTERVAL '15 minutes'
           ELSE auth_login_attempts.blocked_until END
       RETURNING failures,blocked_until`,
      [bucket.key,bucket.limit]
    );
    results.push({failures:Number(rows[0].failures),blockedUntil:rows[0].blocked_until?new Date(rows[0].blocked_until):null});
  }
  return results;
}
export async function clearLoginFailures(identifier:string,ip:string|null) {
  const database=db(); if(!database) throw new Error('Database is not configured'); await ensureAuthSchema(database);
  // A successful login clears only the account bucket. IP history is retained so
  // a successful attempt against one account cannot erase failures against others.
  const [accountBucket]=loginAttemptBuckets(identifier,ip);
  await database.query('DELETE FROM auth_login_attempts WHERE bucket_key=$1',[accountBucket.key]);
}
