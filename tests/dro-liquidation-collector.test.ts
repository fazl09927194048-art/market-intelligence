import test from 'node:test';
import assert from 'node:assert/strict';
import { parseCollectorConfig, signLiquidationBatch } from '../lib/dro-liquidation-collector-config';

const env = {
  DRO_LIQUIDATION_SYMBOLS: 'btcusdt, ETHUSDT,btcusdt',
  DRO_LEARNING_TOKEN: 'a'.repeat(32),
  DRO_LIQUIDATION_INGEST_SECRET: 'b'.repeat(48),
} as unknown as NodeJS.ProcessEnv;

test('collector config normalizes and deduplicates symbol allowlist', () => {
  const config = parseCollectorConfig(env);
  assert.deepEqual(config.symbols, ['BTCUSDT', 'ETHUSDT']);
  assert.equal(new URL(config.ingestUrl).protocol, 'https:');
});

test('collector fails closed on malformed symbols, missing secrets and insecure endpoints', () => {
  assert.throws(() => parseCollectorConfig({ ...env, DRO_LIQUIDATION_SYMBOLS: 'BTCUSDT, bad-symbol' }), /symbols/);
  assert.throws(() => parseCollectorConfig({ ...env, DRO_LEARNING_TOKEN: '' }), /requires/);
  assert.throws(() => parseCollectorConfig({ ...env, DRO_LIQUIDATION_INGEST_URL: 'http://example.com/ingest' }), /HTTPS/);
});

test('collector signs the exact serialized request body with HMAC-SHA256', () => {
  const raw = '[{"e":"forceOrder"}]';
  assert.match(signLiquidationBatch(raw, 'secret'), /^[a-f0-9]{64}$/);
  assert.notEqual(signLiquidationBatch(raw, 'secret'), signLiquidationBatch(raw + ' ', 'secret'));
});
