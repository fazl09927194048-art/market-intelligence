import { readFile } from "node:fs/promises";
import pg from "pg";

const raw = process.env.DRO_TEST_DATABASE_URL;
if (!raw) throw new Error("DRO_TEST_DATABASE_URL is required; production DATABASE_URL is never used.");
const parsed = new URL(raw);
const dbName = decodeURIComponent(parsed.pathname.replace(/^\//, ""));
if (dbName !== "dro_test_db") throw new Error("Refusing to run: target database name must be exactly dro_test_db.");
if (!parsed.hostname.endsWith(".render.com")) throw new Error("Refusing to run: expected a Render PostgreSQL hostname.");
if (!parsed.username || !parsed.password) throw new Error("Refusing to run: database credentials are missing.");
const client = new pg.Client({ connectionString: raw, ssl: { rejectUnauthorized: false }, connectionTimeoutMillis: 10000 });
await client.connect();
try {
  const identity = await client.query("SELECT current_database() AS db, current_user AS usr");
  if (identity.rows[0]?.db !== "dro_test_db") throw new Error("Connected database identity check failed.");
  await client.query("BEGIN");
  await client.query("SELECT pg_advisory_xact_lock(hashtext('dro_test_db_schema_migrations'))");
  await client.query("CREATE TABLE IF NOT EXISTS dro_schema_migrations (version TEXT PRIMARY KEY, checksum TEXT NOT NULL, applied_at TIMESTAMPTZ NOT NULL DEFAULT now())");
  const sql = await readFile(new URL("../db/test/001_dro_test_baseline.sql", import.meta.url), "utf8");
  const crypto = await import("node:crypto");
  const checksum = crypto.createHash("sha256").update(sql).digest("hex");
  const existing = await client.query("SELECT checksum FROM dro_schema_migrations WHERE version='001_dro_test_baseline'");
  if (existing.rowCount) {
    if (existing.rows[0].checksum !== checksum) throw new Error("Migration checksum mismatch; refusing to alter an applied migration.");
    console.log("Migration already applied; schema unchanged.");
  } else {
    await client.query(sql);
    await client.query("INSERT INTO dro_schema_migrations(version,checksum) VALUES($1,$2)", ["001_dro_test_baseline", checksum]);
    console.log("Baseline migration applied successfully to dro_test_db.");
  }
  const expectedTables = [
  "users",
  "auth_sessions",
  "auth_verification_codes",
  "auth_verification_sends",
  "exchanges",
  "orders",
  "order_events",
  "trades",
  "trade_events",
  "trade_protection",
  "trade_commands",
  "trade_alerts",
  "trade_outcomes",
  "trading_profiles",
  "risk_settings",
  "audit_logs",
  "analyst_memory",
  "memory_meta",
  "analyst_profiles",
  "forecast_snapshots",
  "forecast_evaluations",
  "dro_predictions",
  "dro_conversation_messages",
  "strategy_versions",
  "strategy_runtime",
  "devices",
  "device_pairings",
  "device_sessions",
  "device_permissions",
  "dro_phone_sessions",
  "dro_action_plans",
  "remote_actions",
  "remote_action_results",
  "remote_control_audit_logs",
  "phone_webrtc_signals",
  "demo_accounts",
  "demo_ledger",
  "demo_trades",
  "shared_market_watchlist",
  "dro_historical_futures_candles",
  "dro_historical_futures_funding",
  "dro_historical_futures_funding_coverage",
  "dro_historical_futures_liquidations",
  "dro_historical_futures_open_interest",
  "dro_historical_futures_open_interest_coverage",
  "dro_futures_depth_books"
];
  const tableCheck = await client.query(
    "SELECT table_name FROM information_schema.tables WHERE table_schema='public' AND table_type='BASE TABLE'"
  );
  const actualTables = new Set(tableCheck.rows.map((row) => row.table_name));
  const missingTables = expectedTables.filter((name) => !actualTables.has(name));
  if (missingTables.length) throw new Error(`Schema verification failed; missing tables: ${missingTables.join(", ")}`);
  const criticalColumns = [
    ["users", "phone"], ["trades", "parent_trade_id"], ["risk_settings", "emergency_stop"],
    ["forecast_evaluations", "strategy_version"], ["demo_ledger", "reference"],
    ["demo_trades", "remaining_quantity"], ["remote_actions", "idempotency_key"],
    ["phone_webrtc_signals", "session_id"], ["dro_historical_futures_candles", "open_time"]
  ];
  for (const [table, column] of criticalColumns) {
    const found = await client.query(
      "SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name=$1 AND column_name=$2",
      [table, column]
    );
    if (!found.rowCount) throw new Error(`Schema verification failed; missing column ${table}.${column}`);
  }
  console.log(`Schema verified: ${expectedTables.length} required tables and ${criticalColumns.length} critical columns.`);
  // Commit only after every schema check passes, so failures roll back the baseline DDL.
  await client.query("COMMIT");
} catch (error) {
  await client.query("ROLLBACK").catch(() => {});
  throw error;
} finally {
  await client.end();
}
