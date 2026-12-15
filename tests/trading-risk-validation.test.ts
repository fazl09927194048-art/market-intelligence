import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeTradingRiskPatch } from '../lib/exchange/risk-validation';

const current={max_order_usd:100,max_position_usd:500,max_daily_loss_usd:50,max_trades:10,max_leverage:1,allowed_symbols:[],allowed_exchanges:['binance'],execution_mode:'PAPER',autonomous_enabled:false,emergency_stop:true};

test('preserves strict boolean values and rejects string false/true',()=>{
  assert.equal(normalizeTradingRiskPatch({autonomous_enabled:false,emergency_stop:false},current).autonomous_enabled,false);
  assert.throws(()=>normalizeTradingRiskPatch({autonomous_enabled:'false'},current),/boolean/);
  assert.throws(()=>normalizeTradingRiskPatch({emergency_stop:'false'},current),/boolean/);
});

test('rejects invalid execution modes and out-of-range risk limits',()=>{
  assert.throws(()=>normalizeTradingRiskPatch({execution_mode:'LIVE'},current),/execution mode/);
  assert.throws(()=>normalizeTradingRiskPatch({max_leverage:999},current),/risk limits/);
  assert.throws(()=>normalizeTradingRiskPatch({max_trades:1.5},current),/risk limits/);
});

test('normalizes and bounds allowed symbols and exchanges',()=>{
  const result=normalizeTradingRiskPatch({allowed_symbols:['btcusdt','ETHUSDT','BTCUSDT'],allowed_exchanges:['BINANCE','toobit']},current);
  assert.deepEqual(result.allowed_symbols,['BTCUSDT','ETHUSDT']);
  assert.deepEqual(result.allowed_exchanges,['binance','toobit']);
  assert.throws(()=>normalizeTradingRiskPatch({allowed_exchanges:['unknown']},current),/allowed exchanges/);
  assert.throws(()=>normalizeTradingRiskPatch({allowed_symbols:['BTC/USDT']},current),/allowed symbols/);
});
