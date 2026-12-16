import test from 'node:test';
import assert from 'node:assert/strict';
import { assessRisk, riskAllowsDirectionalEntry, type RiskSnapshot } from '../lib/risk-engine';

const snapshot=(level:RiskSnapshot['level'],positionRisk:RiskSnapshot['positionRisk']):RiskSnapshot=>({
 level,positionRisk,score:0,reasons:[],controls:[],volatility:'NORMAL',liquidity:'unknown',derivatives:'unavailable',
});

test('allows reduced or normal risk but blocks blocked and extreme risk states',()=>{
 assert.equal(riskAllowsDirectionalEntry(snapshot('LOW','NORMAL')),true);
 assert.equal(riskAllowsDirectionalEntry(snapshot('MODERATE','NORMAL')),true);
 assert.equal(riskAllowsDirectionalEntry(snapshot('HIGH','REDUCED')),true);
 assert.equal(riskAllowsDirectionalEntry(snapshot('EXTREME','AVOID')),false);
 assert.equal(riskAllowsDirectionalEntry(snapshot('BLOCKED','AVOID')),false);
});

test('never allows a snapshot marked AVOID regardless of its nominal level',()=>{
 assert.equal(riskAllowsDirectionalEntry(snapshot('LOW','AVOID')),false);
});


test('blocks risk approval when critical Futures feeds are degraded, missing, or down', () => {
 const technical = { volatility: { regime: 'NORMAL' }, liquidity: { imbalance: 0 } } as any;
 const signal = { dataFresh: true, signal: 'LONG' } as any;
 const makeData = (priceStatus: string | undefined, candleStatus: string | undefined) => ({
  futures: { fundingRate: 0 },
  sourceHealth: {
   ...(priceStatus === undefined ? {} : { 'Binance Futures Price': priceStatus }),
   ...(candleStatus === undefined ? {} : { 'Binance Futures OHLCV': candleStatus }),
  },
 }) as any;
 for (const data of [
  makeData('degraded', 'healthy'),
  makeData('healthy', 'degraded'),
  makeData('down', 'healthy'),
  makeData('healthy', undefined),
  makeData(undefined, undefined),
 ]) {
  const risk = assessRisk(data, technical, signal);
  assert.equal(risk.level, 'BLOCKED');
  assert.equal(risk.positionRisk, 'AVOID');
  assert.equal(riskAllowsDirectionalEntry(risk), false);
 }
});

test('allows low-risk assessment only when both critical Futures feeds are explicitly healthy', () => {
 const data = {
  futures: { fundingRate: 0 },
  sourceHealth: { 'Binance Futures Price': 'healthy', 'Binance Futures OHLCV': 'healthy' },
 } as any;
 const technical = { volatility: { regime: 'NORMAL' }, liquidity: { imbalance: 0 } } as any;
 const signal = { dataFresh: true, signal: 'LONG' } as any;
 const risk = assessRisk(data, technical, signal);
 assert.equal(risk.level, 'LOW');
 assert.equal(riskAllowsDirectionalEntry(risk), true);
});
