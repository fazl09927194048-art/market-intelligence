import { Pool } from 'pg';

let pool: Pool | null = null;
let ready = false;

function getPool() {
  if (!process.env.DATABASE_URL) return null;
  if (!pool) pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 3 });
  return pool;
}

export async function ensureDroLearningSchema() {
  const db = getPool();
  if (!db || ready) return Boolean(db);
  await db.query(`
    CREATE TABLE IF NOT EXISTS dro_predictions (
      id TEXT PRIMARY KEY, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      symbol TEXT NOT NULL, interval TEXT NOT NULL, direction TEXT NOT NULL,
      confidence DOUBLE PRECISION NOT NULL DEFAULT 0, entry DOUBLE PRECISION,
      target DOUBLE PRECISION, stop_loss DOUBLE PRECISION, horizon_minutes INTEGER, outcome TEXT,
      actual_direction TEXT, evaluated_at TIMESTAMPTZ
    );
    CREATE INDEX IF NOT EXISTS idx_dro_predictions_symbol_created
      ON dro_predictions(symbol, created_at DESC);
  `);
  await db.query(`ALTER TABLE dro_predictions ADD COLUMN IF NOT EXISTS horizon_minutes INTEGER`);
  ready = true; return true;
}

export async function persistPrediction(item: any) {
  const db = getPool(); if (!db) return false; await ensureDroLearningSchema();
  await db.query(`INSERT INTO dro_predictions
    (id,created_at,symbol,interval,direction,confidence,entry,target,stop_loss,horizon_minutes)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) ON CONFLICT (id) DO NOTHING`,
    [item.id,item.createdAt,item.symbol,item.interval,item.direction,item.confidence,item.entry ?? null,item.target ?? null,item.stopLoss ?? null,item.horizonMinutes ?? null]);
  return true;
}

export async function persistEvaluation(item: any) {
  const db = getPool(); if (!db) return false; await ensureDroLearningSchema();
  await db.query(`UPDATE dro_predictions SET outcome=$2,actual_direction=$3,evaluated_at=$4 WHERE id=$1`,
    [item.id,item.outcome,item.actualDirection,item.evaluatedAt]); return true;
}

export async function getPersistentMetrics(symbol?: string) {
  const db = getPool(); if (!db) return null; await ensureDroLearningSchema();
  const params: any[] = []; const where = symbol ? 'WHERE symbol=$1' : '';
  if (symbol) params.push(symbol);
  const sql = `SELECT COUNT(*)::int samples, COUNT(*) FILTER (WHERE outcome IS NOT NULL)::int evaluated, COUNT(*) FILTER (WHERE outcome='WIN')::int wins, COUNT(*) FILTER (WHERE outcome='LOSS')::int losses, COUNT(*) FILTER (WHERE outcome='NEUTRAL')::int neutral, COUNT(*) FILTER (WHERE outcome IS NOT NULL AND direction=actual_direction)::int directional, COALESCE(AVG(confidence),0) avg_confidence FROM dro_predictions ` + where;
  const { rows } = await db.query(sql, params); const r = rows[0] || {}; const evaluated=Number(r.evaluated||0);
  const wl=Number(r.wins||0)+Number(r.losses||0);
  return {samples:Number(r.samples||0),evaluated,wins:Number(r.wins||0),losses:Number(r.losses||0),neutral:Number(r.neutral||0),accuracy:evaluated?Number(((Number(r.directional||0)/evaluated)*100).toFixed(2)):0,winRate:wl?Number(((Number(r.wins||0)/wl)*100).toFixed(2)):0,avgConfidence:Number(Number(r.avg_confidence||0).toFixed(2))};
}

export async function evaluateDuePredictions(fetchOutcome: (row: { symbol: string; interval: string; direction: string; createdAt: string; entry: number | null; target: number | null; stopLoss: number | null; horizonMinutes: number | null }) => Promise<{ outcome: 'WIN'|'LOSS'|'NEUTRAL'; actualDirection: string } | null>, limit = 50) {
  const db = getPool();
  if (!db) return { evaluated: 0, skipped: 0, persistent: false };
  await ensureDroLearningSchema();
  const { rows } = await db.query(
    `SELECT id,symbol,interval,direction,created_at,entry,target,stop_loss,horizon_minutes
     FROM dro_predictions
     WHERE outcome IS NULL AND created_at < NOW() - INTERVAL '15 minutes'
     ORDER BY created_at ASC LIMIT $1`, [Math.max(1, Math.min(limit, 200))]
  );
  let evaluated = 0, skipped = 0;
  for (const row of rows) {
    try {
      const result = await fetchOutcome({
        symbol: row.symbol,
        interval: row.interval,
        direction: row.direction,
        createdAt: row.created_at instanceof Date ? row.created_at.toISOString() : new Date(row.created_at).toISOString(),
        entry: row.entry === null ? null : Number(row.entry),
        target: row.target === null ? null : Number(row.target),
        stopLoss: row.stop_loss === null ? null : Number(row.stop_loss),
        horizonMinutes: row.horizon_minutes === null ? null : Number(row.horizon_minutes),
      });
      if (!result) { skipped++; continue; }
      const normalized = String(result.actualDirection).toUpperCase();
      const outcome = result.outcome;
      await db.query(
        `UPDATE dro_predictions SET outcome=$2,actual_direction=$3,evaluated_at=NOW() WHERE id=$1`,
        [row.id, outcome, normalized]
      );
      evaluated++;
    } catch { skipped++; }
  }
  return { evaluated, skipped, persistent: true };
}


/** Persist bounded, user-scoped conversation history when PostgreSQL is configured. */
export async function persistConversationMessage(userId: string, role: 'user' | 'assistant', text: string) {
  const db = getPool();
  if (!db || !userId) return false;
  const clean = String(text || '').trim().slice(0, 2400);
  if (!clean) return false;
  await ensureDroConversationSchema();
  await db.query(
    `INSERT INTO dro_conversation_messages (user_id, role, content) VALUES ($1, $2, $3)`,
    [userId.slice(0, 180), role, clean]
  );
  await db.query(
    `DELETE FROM dro_conversation_messages WHERE user_id = $1 AND id NOT IN (
      SELECT id FROM dro_conversation_messages WHERE user_id = $1 ORDER BY created_at DESC, id DESC LIMIT 40
    )`, [userId.slice(0, 180)]
  );
  return true;
}

let conversationSchemaReady = false;
async function ensureDroConversationSchema() {
  const db = getPool();
  if (!db || conversationSchemaReady) return Boolean(db);
  await db.query(`
    CREATE TABLE IF NOT EXISTS dro_conversation_messages (
      id BIGSERIAL PRIMARY KEY,
      user_id TEXT NOT NULL,
      role TEXT NOT NULL CHECK (role IN ('user', 'assistant')),
      content TEXT NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS idx_dro_conversation_user_created
      ON dro_conversation_messages(user_id, created_at DESC, id DESC);
  `);
  conversationSchemaReady = true;
  return true;
}

export async function getPersistentConversation(userId: string, limit = 12) {
  const db = getPool();
  if (!db || !userId) return [];
  await ensureDroConversationSchema();
  const safeLimit = Math.max(1, Math.min(Math.trunc(limit) || 12, 40));
  const { rows } = await db.query(
    `SELECT role, content AS text, created_at AS at FROM (
      SELECT id, role, content, created_at FROM dro_conversation_messages
      WHERE user_id = $1 ORDER BY created_at DESC, id DESC LIMIT $2
    ) recent ORDER BY created_at ASC, id ASC`,
    [userId.slice(0, 180), safeLimit]
  );
  return rows.map((row: any) => ({ role: row.role === 'assistant' ? 'assistant' : 'user', text: String(row.text || '').slice(0, 2400), at: row.at }));
}

/** Report conversation-storage readiness without exposing database details or user data. */
export async function getConversationStorageStatus() {
  const db = getPool();
  if (!db) return { configured: false, reachable: false, schemaReady: false };
  try {
    await ensureDroConversationSchema();
    await db.query('SELECT 1');
    return { configured: true, reachable: true, schemaReady: true };
  } catch {
    conversationSchemaReady = false;
    return { configured: true, reachable: false, schemaReady: false };
  }
}

