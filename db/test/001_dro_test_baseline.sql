-- DRO test database baseline. Derived from current runtime schema definitions.
-- Safe to re-run: CREATE TABLE/INDEX IF NOT EXISTS; no DROP/TRUNCATE/DELETE.
CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- 001: identity (phone is intentionally nullable, matching runtime auth).
CREATE TABLE IF NOT EXISTS users (
 id UUID PRIMARY KEY DEFAULT gen_random_uuid(), name TEXT NOT NULL, email TEXT NOT NULL,
 phone TEXT, password_hash TEXT NOT NULL, email_verified BOOLEAN NOT NULL DEFAULT FALSE,
 phone_verified BOOLEAN NOT NULL DEFAULT FALSE, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
 updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), last_login_at TIMESTAMPTZ
);
CREATE UNIQUE INDEX IF NOT EXISTS users_email_lower_uidx ON users (LOWER(email));
CREATE UNIQUE INDEX IF NOT EXISTS users_phone_uidx ON users (phone);
CREATE TABLE IF NOT EXISTS auth_sessions (
 id UUID PRIMARY KEY DEFAULT gen_random_uuid(), user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 token_hash TEXT NOT NULL UNIQUE, expires_at TIMESTAMPTZ NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
 last_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), ip TEXT, user_agent TEXT
);
CREATE INDEX IF NOT EXISTS auth_sessions_user_idx ON auth_sessions(user_id);
CREATE INDEX IF NOT EXISTS auth_sessions_expiry_idx ON auth_sessions(expires_at);
CREATE TABLE IF NOT EXISTS auth_verification_codes (
 id UUID PRIMARY KEY DEFAULT gen_random_uuid(), user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 channel TEXT NOT NULL CHECK (channel IN ('email','phone')), code_hash TEXT NOT NULL,
 expires_at TIMESTAMPTZ NOT NULL, attempts INTEGER NOT NULL DEFAULT 0, consumed_at TIMESTAMPTZ,
 created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS auth_verification_user_channel_idx ON auth_verification_codes(user_id,channel,created_at DESC);
CREATE TABLE IF NOT EXISTS auth_verification_sends (
 user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 channel TEXT NOT NULL CHECK (channel IN ('email','phone')), last_sent_at TIMESTAMPTZ NOT NULL,
 PRIMARY KEY(user_id,channel)
);

-- 002: exchange, order lifecycle, risk and audit.
CREATE TABLE IF NOT EXISTS exchanges (
 id UUID PRIMARY KEY DEFAULT gen_random_uuid(), user_id TEXT NOT NULL, name TEXT NOT NULL,
 environment TEXT NOT NULL, account_type TEXT NOT NULL, encrypted_api_key TEXT NOT NULL,
 encrypted_api_secret TEXT NOT NULL, encrypted_passphrase TEXT, permissions JSONB NOT NULL DEFAULT '{}'::jsonb,
 connected BOOLEAN NOT NULL DEFAULT FALSE, last_sync TIMESTAMPTZ, created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
 updated_at TIMESTAMPTZ NOT NULL DEFAULT now(), UNIQUE(user_id,name,environment,account_type)
);
CREATE TABLE IF NOT EXISTS orders (
 id UUID PRIMARY KEY DEFAULT gen_random_uuid(), user_id TEXT NOT NULL, exchange_id UUID NOT NULL,
 symbol TEXT NOT NULL, side TEXT NOT NULL, type TEXT NOT NULL, quantity NUMERIC, quote_quantity NUMERIC,
 price NUMERIC, client_order_id TEXT NOT NULL, exchange_order_id TEXT, status TEXT NOT NULL DEFAULT 'CREATED',
 raw JSONB NOT NULL DEFAULT '{}'::jsonb, created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
 updated_at TIMESTAMPTZ NOT NULL DEFAULT now(), UNIQUE(exchange_id,client_order_id)
);
CREATE TABLE IF NOT EXISTS order_events (
 id BIGSERIAL PRIMARY KEY, order_id UUID NOT NULL, from_status TEXT, to_status TEXT, event TEXT,
 raw JSONB NOT NULL DEFAULT '{}'::jsonb, created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS trades (
 id UUID PRIMARY KEY DEFAULT gen_random_uuid(), user_id TEXT NOT NULL, exchange_id UUID NOT NULL,
 symbol TEXT NOT NULL, side TEXT NOT NULL, execution_mode TEXT NOT NULL, order_id UUID,
 exchange_order_id TEXT, client_order_id TEXT, strategy_version TEXT, dro_version TEXT, cycle_id TEXT,
 decision_trace_id TEXT, state TEXT NOT NULL DEFAULT 'CREATED', planned_entry NUMERIC, submitted_price NUMERIC,
 average_fill_price NUMERIC, last_fill_price NUMERIC, original_quantity NUMERIC,
 filled_quantity NUMERIC NOT NULL DEFAULT 0, remaining_quantity NUMERIC NOT NULL DEFAULT 0,
 closed_quantity NUMERIC NOT NULL DEFAULT 0, stop_price NUMERIC, take_profit_price NUMERIC,
 realized_pnl NUMERIC, unrealized_pnl NUMERIC, realized_pnl_pct NUMERIC, unrealized_pnl_pct NUMERIC,
 fees NUMERIC NOT NULL DEFAULT 0, actual_slippage NUMERIC, planned_horizon_minutes INTEGER,
 thesis_status TEXT NOT NULL DEFAULT 'UNKNOWN', risk_level TEXT NOT NULL DEFAULT 'LOW', exit_reason TEXT,
 created_at TIMESTAMPTZ NOT NULL DEFAULT now(), approved_at TIMESTAMPTZ, submitted_at TIMESTAMPTZ,
 first_fill_at TIMESTAMPTZ, filled_at TIMESTAMPTZ, closed_at TIMESTAMPTZ,
 updated_at TIMESTAMPTZ NOT NULL DEFAULT now(), mfe NUMERIC, mae NUMERIC,
 current_price NUMERIC, current_notional NUMERIC, parent_trade_id UUID
);
CREATE INDEX IF NOT EXISTS trades_parent_trade_id_idx ON trades(parent_trade_id);
CREATE TABLE IF NOT EXISTS trade_events (
 id BIGSERIAL PRIMARY KEY, trade_id UUID NOT NULL, previous_state TEXT, new_state TEXT,
 event TEXT NOT NULL, actor TEXT NOT NULL DEFAULT 'system', reason TEXT,
 raw JSONB NOT NULL DEFAULT '{}'::jsonb, created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS trade_protection (
 id UUID PRIMARY KEY DEFAULT gen_random_uuid(), trade_id UUID NOT NULL UNIQUE,
 stop_order_id TEXT, take_profit_order_id TEXT, stop_price NUMERIC, take_profit_price NUMERIC,
 status TEXT NOT NULL DEFAULT 'PENDING', created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
 verified_at TIMESTAMPTZ, updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS trade_protection_trade_id_unique ON trade_protection(trade_id);
CREATE TABLE IF NOT EXISTS trade_commands (
 id UUID PRIMARY KEY DEFAULT gen_random_uuid(), trade_id UUID, user_id TEXT NOT NULL, intent TEXT NOT NULL,
 payload JSONB NOT NULL DEFAULT '{}'::jsonb, status TEXT NOT NULL DEFAULT 'RECEIVED',
 idempotency_key TEXT NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
 updated_at TIMESTAMPTZ NOT NULL DEFAULT now(), UNIQUE(user_id,idempotency_key)
);
CREATE TABLE IF NOT EXISTS trade_alerts (
 id UUID PRIMARY KEY DEFAULT gen_random_uuid(), trade_id UUID, user_id TEXT NOT NULL,
 alert_type TEXT NOT NULL, severity TEXT NOT NULL DEFAULT 'INFO', message TEXT NOT NULL,
 dedupe_key TEXT NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
 acknowledged_at TIMESTAMPTZ, UNIQUE(user_id,dedupe_key)
);
CREATE TABLE IF NOT EXISTS trade_outcomes (
 id UUID PRIMARY KEY DEFAULT gen_random_uuid(), trade_id UUID NOT NULL UNIQUE,
 prediction JSONB NOT NULL DEFAULT '{}'::jsonb, execution JSONB NOT NULL DEFAULT '{}'::jsonb,
 pnl NUMERIC, mfe NUMERIC, mae NUMERIC, duration_seconds BIGINT, exit_reason TEXT,
 thesis_validity TEXT, regime TEXT, liquidity JSONB NOT NULL DEFAULT '{}'::jsonb,
 analyst_outcomes JSONB NOT NULL DEFAULT '{}'::jsonb, execution_quality JSONB NOT NULL DEFAULT '{}'::jsonb,
 prediction_at TIMESTAMPTZ, outcome_at TIMESTAMPTZ NOT NULL DEFAULT now(), strategy_version TEXT
);
CREATE TABLE IF NOT EXISTS trading_profiles (
 id UUID PRIMARY KEY DEFAULT gen_random_uuid(), user_id TEXT NOT NULL, name TEXT NOT NULL,
 max_order_usd NUMERIC NOT NULL DEFAULT 100, max_position_usd NUMERIC NOT NULL DEFAULT 500,
 max_daily_loss_usd NUMERIC NOT NULL DEFAULT 50, max_trades INTEGER NOT NULL DEFAULT 10,
 max_leverage NUMERIC NOT NULL DEFAULT 1, allowed_symbols TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
 allowed_exchanges TEXT[] NOT NULL DEFAULT ARRAY['binance'], execution_mode TEXT NOT NULL DEFAULT 'PAPER',
 autonomous_enabled BOOLEAN NOT NULL DEFAULT FALSE
);
CREATE TABLE IF NOT EXISTS risk_settings (
 id UUID PRIMARY KEY DEFAULT gen_random_uuid(), user_id TEXT UNIQUE NOT NULL,
 max_order_usd NUMERIC NOT NULL DEFAULT 100, max_position_usd NUMERIC NOT NULL DEFAULT 500,
 max_daily_loss_usd NUMERIC NOT NULL DEFAULT 50, max_trades INTEGER NOT NULL DEFAULT 10,
 max_leverage NUMERIC NOT NULL DEFAULT 1, allowed_symbols TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
 allowed_exchanges TEXT[] NOT NULL DEFAULT ARRAY['binance'], execution_mode TEXT NOT NULL DEFAULT 'PAPER',
 autonomous_enabled BOOLEAN NOT NULL DEFAULT FALSE, emergency_stop BOOLEAN NOT NULL DEFAULT TRUE,
 updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS audit_logs (
 id BIGSERIAL PRIMARY KEY, user_id TEXT, action TEXT, exchange TEXT, symbol TEXT,
 order_id TEXT, source TEXT, result TEXT, status TEXT, error TEXT,
 created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 003: analyst memory and forecast evaluation. Evaluation table precedes any ALTER/index.
CREATE TABLE IF NOT EXISTS analyst_memory (
 id TEXT PRIMARY KEY, analyst_id TEXT NOT NULL, kind TEXT NOT NULL, created_at TIMESTAMPTZ NOT NULL,
 symbol TEXT NOT NULL, regime TEXT NOT NULL, summary TEXT NOT NULL, evidence JSONB NOT NULL DEFAULT '[]'::jsonb,
 tags JSONB NOT NULL DEFAULT '[]'::jsonb, confidence REAL NOT NULL DEFAULT 0, outcome TEXT,
 return_pct REAL, source TEXT NOT NULL DEFAULT 'validated-market-loop'
);
CREATE INDEX IF NOT EXISTS analyst_memory_analyst_time_idx ON analyst_memory(analyst_id,created_at DESC);
CREATE INDEX IF NOT EXISTS analyst_memory_symbol_time_idx ON analyst_memory(symbol,created_at DESC);
CREATE INDEX IF NOT EXISTS analyst_memory_kind_idx ON analyst_memory(kind);
CREATE TABLE IF NOT EXISTS memory_meta (
 key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE TABLE IF NOT EXISTS analyst_profiles (
 analyst_id TEXT PRIMARY KEY, observations INTEGER NOT NULL DEFAULT 0, evaluated_predictions INTEGER NOT NULL DEFAULT 0,
 wins INTEGER NOT NULL DEFAULT 0, losses INTEGER NOT NULL DEFAULT 0, invalidated INTEGER NOT NULL DEFAULT 0,
 open_count INTEGER NOT NULL DEFAULT 0, win_rate REAL, average_return_pct REAL,
 confidence_reliability REAL NOT NULL DEFAULT 0.5, current_weight REAL NOT NULL DEFAULT 1,
 specialization JSONB NOT NULL DEFAULT '[]'::jsonb, recent_lessons JSONB NOT NULL DEFAULT '[]'::jsonb,
 last_updated TIMESTAMPTZ
);
CREATE TABLE IF NOT EXISTS forecast_snapshots (
 id TEXT PRIMARY KEY, symbol TEXT NOT NULL, interval TEXT NOT NULL, forecast_at TIMESTAMPTZ NOT NULL,
 bias TEXT NOT NULL, confidence DOUBLE PRECISION NOT NULL, start_price DOUBLE PRECISION NOT NULL,
 expected_low DOUBLE PRECISION, expected_high DOUBLE PRECISION, horizon_ms BIGINT NOT NULL,
 cycle_id TEXT NOT NULL, strategy_version TEXT, evaluated BOOLEAN NOT NULL DEFAULT FALSE,
 evaluation_claimed_at TIMESTAMPTZ
);
CREATE TABLE IF NOT EXISTS forecast_evaluations (
 id TEXT PRIMARY KEY, symbol TEXT NOT NULL, forecast_at TIMESTAMPTZ NOT NULL,
 evaluated_at TIMESTAMPTZ NOT NULL, horizon_ms BIGINT NOT NULL, bias TEXT NOT NULL,
 outcome TEXT NOT NULL, start_price DOUBLE PRECISION NOT NULL, end_price DOUBLE PRECISION NOT NULL,
 return_pct DOUBLE PRECISION NOT NULL, direction_correct BOOLEAN, error_pct DOUBLE PRECISION NOT NULL,
 confidence DOUBLE PRECISION NOT NULL, calibration_gap DOUBLE PRECISION, strategy_version TEXT
);
CREATE INDEX IF NOT EXISTS forecast_snapshots_due_idx ON forecast_snapshots(evaluated,forecast_at,horizon_ms);
CREATE INDEX IF NOT EXISTS forecast_snapshots_claim_idx ON forecast_snapshots(evaluation_claimed_at);
CREATE INDEX IF NOT EXISTS forecast_eval_symbol_time_idx ON forecast_evaluations(symbol,evaluated_at DESC);
CREATE INDEX IF NOT EXISTS forecast_eval_outcome_idx ON forecast_evaluations(outcome,evaluated_at DESC);

-- 004: learning records and conversation history.
CREATE TABLE IF NOT EXISTS dro_predictions (
 id TEXT PRIMARY KEY, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), symbol TEXT NOT NULL,
 interval TEXT NOT NULL, direction TEXT NOT NULL, confidence DOUBLE PRECISION NOT NULL DEFAULT 0,
 entry DOUBLE PRECISION, target DOUBLE PRECISION, stop_loss DOUBLE PRECISION, horizon_minutes INTEGER,
 outcome TEXT, actual_direction TEXT, evaluated_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_dro_predictions_symbol_created ON dro_predictions(symbol,created_at DESC);
CREATE TABLE IF NOT EXISTS dro_conversation_messages (
 id BIGSERIAL PRIMARY KEY, user_id TEXT NOT NULL,
 role TEXT NOT NULL CHECK (role IN ('user','assistant')), content TEXT NOT NULL,
 created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_dro_conversation_user_created ON dro_conversation_messages(user_id,created_at DESC,id DESC);

-- 005: strategy versions.
CREATE TABLE IF NOT EXISTS strategy_versions (
 id TEXT PRIMARY KEY, parent_version TEXT NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
 status TEXT NOT NULL, metrics JSONB NOT NULL DEFAULT '{}'::jsonb, forward_metrics JSONB,
 reason TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS strategy_versions_status_idx ON strategy_versions(status,created_at DESC);
CREATE TABLE IF NOT EXISTS strategy_runtime (
 id TEXT PRIMARY KEY CHECK(id='active'), version_id TEXT NOT NULL, updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 006: device control (identity tables must already exist).
CREATE TABLE IF NOT EXISTS devices (
 id UUID PRIMARY KEY DEFAULT gen_random_uuid(), user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 device_id TEXT NOT NULL UNIQUE, name TEXT NOT NULL DEFAULT 'Android', platform TEXT NOT NULL DEFAULT 'android',
 public_key TEXT, trusted BOOLEAN NOT NULL DEFAULT FALSE, revoked BOOLEAN NOT NULL DEFAULT FALSE,
 last_seen_at TIMESTAMPTZ, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS devices_user_idx ON devices(user_id);
CREATE TABLE IF NOT EXISTS device_pairings (
 id UUID PRIMARY KEY DEFAULT gen_random_uuid(), user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 code_hash TEXT NOT NULL, expires_at TIMESTAMPTZ NOT NULL, used_at TIMESTAMPTZ, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS device_pairings_user_idx ON device_pairings(user_id,expires_at);
CREATE INDEX IF NOT EXISTS device_pairings_user_idx ON device_pairings(user_id,expires_at);
CREATE TABLE IF NOT EXISTS device_sessions (
 id UUID PRIMARY KEY DEFAULT gen_random_uuid(), device_id UUID NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
 user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE, token_hash TEXT NOT NULL UNIQUE,
 state TEXT NOT NULL DEFAULT 'CONNECTING', mode TEXT NOT NULL DEFAULT 'ASSIST',
 expires_at TIMESTAMPTZ NOT NULL, revoked_at TIMESTAMPTZ, last_seen_at TIMESTAMPTZ,
 created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS device_sessions_user_idx ON device_sessions(user_id,expires_at);
CREATE TABLE IF NOT EXISTS device_permissions (
 device_id UUID PRIMARY KEY REFERENCES devices(id) ON DELETE CASCADE, overlay BOOLEAN NOT NULL DEFAULT FALSE,
 notification BOOLEAN NOT NULL DEFAULT FALSE, media_projection BOOLEAN NOT NULL DEFAULT FALSE,
 accessibility BOOLEAN NOT NULL DEFAULT FALSE, updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE TABLE IF NOT EXISTS dro_phone_sessions (
 id UUID PRIMARY KEY DEFAULT gen_random_uuid(), user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 device_id UUID NOT NULL REFERENCES devices(id) ON DELETE CASCADE, session_id TEXT NOT NULL UNIQUE,
 mode TEXT NOT NULL DEFAULT 'ASSIST', status TEXT NOT NULL DEFAULT 'CONNECTING',
 emergency_stopped BOOLEAN NOT NULL DEFAULT FALSE, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), ended_at TIMESTAMPTZ
);
CREATE TABLE IF NOT EXISTS dro_action_plans (
 id UUID PRIMARY KEY DEFAULT gen_random_uuid(), phone_session_id UUID REFERENCES dro_phone_sessions(id) ON DELETE SET NULL,
 user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE, command TEXT NOT NULL,
 plan JSONB NOT NULL DEFAULT '{}'::jsonb, state TEXT NOT NULL DEFAULT 'REQUESTED',
 created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), completed_at TIMESTAMPTZ
);
CREATE TABLE IF NOT EXISTS remote_actions (
 id UUID PRIMARY KEY DEFAULT gen_random_uuid(), phone_session_id UUID REFERENCES dro_phone_sessions(id) ON DELETE SET NULL,
 user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE, action_type TEXT NOT NULL,
 payload JSONB NOT NULL DEFAULT '{}'::jsonb, state TEXT NOT NULL DEFAULT 'REQUESTED', idempotency_key TEXT,
 created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS remote_actions_idempotency_idx ON remote_actions(user_id,idempotency_key) WHERE idempotency_key IS NOT NULL;
CREATE TABLE IF NOT EXISTS remote_action_results (
 id UUID PRIMARY KEY DEFAULT gen_random_uuid(), action_id UUID NOT NULL REFERENCES remote_actions(id) ON DELETE CASCADE,
 state TEXT NOT NULL, result JSONB NOT NULL DEFAULT '{}'::jsonb, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE TABLE IF NOT EXISTS remote_control_audit_logs (
 id UUID PRIMARY KEY DEFAULT gen_random_uuid(), user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 device_id UUID REFERENCES devices(id) ON DELETE SET NULL,
 session_id UUID REFERENCES dro_phone_sessions(id) ON DELETE SET NULL,
 event TEXT NOT NULL, metadata JSONB NOT NULL DEFAULT '{}'::jsonb, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE TABLE IF NOT EXISTS phone_webrtc_signals (
 id UUID PRIMARY KEY DEFAULT gen_random_uuid(), session_id UUID NOT NULL REFERENCES dro_phone_sessions(id) ON DELETE CASCADE,
 sender TEXT NOT NULL CHECK (sender IN ('web','device')), kind TEXT NOT NULL,
 payload JSONB NOT NULL DEFAULT '{}'::jsonb, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS phone_webrtc_signals_session_idx ON phone_webrtc_signals(session_id,created_at);
CREATE INDEX IF NOT EXISTS phone_webrtc_signals_session_idx ON phone_webrtc_signals(session_id,created_at);

-- 007: demo account and paper-trading ledger; no seeded balance or funds.
CREATE TABLE IF NOT EXISTS demo_accounts (
 user_id TEXT PRIMARY KEY, currency TEXT NOT NULL DEFAULT 'USD', balance NUMERIC(18,8) NOT NULL DEFAULT 0,
 total_funded NUMERIC(18,8) NOT NULL DEFAULT 0, next_funding_at TIMESTAMPTZ NOT NULL,
 created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE TABLE IF NOT EXISTS demo_ledger (
 id BIGSERIAL PRIMARY KEY, user_id TEXT NOT NULL,
 entry_type TEXT NOT NULL CHECK (entry_type IN ('WEEKLY_FUNDING','REALIZED_PNL','FEE','ADJUSTMENT','TRADE_OPEN','TRADE_CLOSE')),
 amount NUMERIC(18,8) NOT NULL, balance_after NUMERIC(18,8) NOT NULL,
 reference TEXT UNIQUE, description TEXT NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS demo_ledger_user_created_idx ON demo_ledger(user_id,created_at DESC);
CREATE TABLE IF NOT EXISTS demo_trades (
 id UUID PRIMARY KEY DEFAULT gen_random_uuid(), user_id TEXT NOT NULL, symbol TEXT NOT NULL,
 side TEXT NOT NULL CHECK (side IN ('LONG','SHORT')), state TEXT NOT NULL DEFAULT 'OPEN' CHECK (state IN ('OPEN','CLOSED')),
 entry_price NUMERIC(24,10) NOT NULL, exit_price NUMERIC(24,10), quantity NUMERIC(24,10) NOT NULL,
 remaining_quantity NUMERIC(24,10) NOT NULL, leverage NUMERIC(10,4) NOT NULL,
 initial_margin NUMERIC(24,10) NOT NULL, remaining_margin NUMERIC(24,10) NOT NULL,
 entry_fee NUMERIC(24,10) NOT NULL DEFAULT 0, exit_fees NUMERIC(24,10) NOT NULL DEFAULT 0,
 realized_pnl NUMERIC(24,10) NOT NULL DEFAULT 0, stop_loss NUMERIC(24,10), take_profit NUMERIC(24,10),
 price_source TEXT NOT NULL DEFAULT 'MANUAL', opened_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
 closed_at TIMESTAMPTZ, updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS demo_trades_user_opened_idx ON demo_trades(user_id,opened_at DESC);
CREATE INDEX IF NOT EXISTS demo_trades_user_state_idx ON demo_trades(user_id,state);

-- 008: shared market data stores.
CREATE TABLE IF NOT EXISTS shared_market_watchlist (
 symbol TEXT PRIMARY KEY, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), created_by TEXT NOT NULL DEFAULT 'site'
);
CREATE TABLE IF NOT EXISTS dro_historical_futures_candles (
 source_id TEXT NOT NULL, source_version TEXT NOT NULL, market_type TEXT NOT NULL CHECK (market_type='FUTURES'),
 symbol TEXT NOT NULL, interval TEXT NOT NULL, open_time BIGINT NOT NULL, close_time BIGINT NOT NULL,
 open_price DOUBLE PRECISION NOT NULL, high_price DOUBLE PRECISION NOT NULL, low_price DOUBLE PRECISION NOT NULL,
 close_price DOUBLE PRECISION NOT NULL, base_volume DOUBLE PRECISION NOT NULL, quote_volume DOUBLE PRECISION NOT NULL,
 trade_count INTEGER NOT NULL, taker_buy_base_volume DOUBLE PRECISION NOT NULL,
 taker_buy_quote_volume DOUBLE PRECISION NOT NULL, ingested_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
 PRIMARY KEY(source_id,symbol,interval,open_time)
);
CREATE INDEX IF NOT EXISTS dro_historical_futures_lookup_idx ON dro_historical_futures_candles(symbol,interval,open_time DESC);
CREATE TABLE IF NOT EXISTS dro_historical_futures_funding (
 source_id TEXT NOT NULL, source_version TEXT NOT NULL, symbol TEXT NOT NULL, funding_time BIGINT NOT NULL,
 funding_rate DOUBLE PRECISION NOT NULL, mark_price DOUBLE PRECISION NOT NULL, ingested_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
 PRIMARY KEY(source_id,symbol,funding_time)
);
CREATE INDEX IF NOT EXISTS dro_historical_futures_funding_lookup_idx ON dro_historical_futures_funding(symbol,funding_time);
CREATE TABLE IF NOT EXISTS dro_historical_futures_funding_coverage (
 source_id TEXT NOT NULL, symbol TEXT NOT NULL, start_time BIGINT NOT NULL, end_time BIGINT NOT NULL,
 source_version TEXT NOT NULL, ingested_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
 PRIMARY KEY(source_id,symbol,start_time,end_time), CHECK(end_time>=start_time)
);
CREATE INDEX IF NOT EXISTS dro_historical_futures_funding_coverage_idx ON dro_historical_futures_funding_coverage(symbol,start_time,end_time);
CREATE TABLE IF NOT EXISTS dro_historical_futures_liquidations (
 source_id TEXT NOT NULL, source_version TEXT NOT NULL, symbol TEXT NOT NULL, order_id TEXT NOT NULL,
 event_time BIGINT NOT NULL, trade_time BIGINT NOT NULL,
 liquidation_side TEXT NOT NULL CHECK(liquidation_side IN ('LONG','SHORT')),
 order_side TEXT NOT NULL CHECK(order_side IN ('BUY','SELL')), order_type TEXT NOT NULL,
 average_price DOUBLE PRECISION NOT NULL, last_filled_quantity DOUBLE PRECISION NOT NULL,
 last_fill_notional DOUBLE PRECISION NOT NULL, cumulative_filled_quantity DOUBLE PRECISION NOT NULL,
 ingested_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
 PRIMARY KEY(source_id,symbol,order_id,trade_time)
);
CREATE INDEX IF NOT EXISTS dro_historical_futures_liquidations_lookup_idx ON dro_historical_futures_liquidations(symbol,trade_time);
CREATE TABLE IF NOT EXISTS dro_historical_futures_open_interest (
 source_id TEXT NOT NULL, source_version TEXT NOT NULL, symbol TEXT NOT NULL, period TEXT NOT NULL,
 timestamp BIGINT NOT NULL, sum_open_interest DOUBLE PRECISION NOT NULL,
 sum_open_interest_value DOUBLE PRECISION NOT NULL, ingested_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
 PRIMARY KEY(source_id,symbol,period,timestamp)
);
CREATE INDEX IF NOT EXISTS dro_historical_futures_oi_lookup_idx ON dro_historical_futures_open_interest(symbol,period,timestamp);
CREATE TABLE IF NOT EXISTS dro_historical_futures_open_interest_coverage (
 source_id TEXT NOT NULL, source_version TEXT NOT NULL, symbol TEXT NOT NULL, period TEXT NOT NULL,
 start_time BIGINT NOT NULL, end_time BIGINT NOT NULL, ingested_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
 PRIMARY KEY(source_id,symbol,period,start_time,end_time), CHECK(end_time>start_time)
);
CREATE TABLE IF NOT EXISTS dro_futures_depth_books (
 symbol TEXT PRIMARY KEY, collector_id TEXT NOT NULL, heartbeat_at BIGINT NOT NULL,
 connected BOOLEAN NOT NULL, status TEXT NOT NULL CHECK(status IN ('synchronized','recovery_required')),
 last_update_id BIGINT, last_received_at_ms BIGINT, bids JSONB NOT NULL, asks JSONB NOT NULL,
 updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS dro_futures_depth_books_updated_idx ON dro_futures_depth_books(updated_at DESC);
