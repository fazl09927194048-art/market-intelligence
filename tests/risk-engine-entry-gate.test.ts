import test from 'node:test';
import assert from 'node:assert/strict';
import { riskAllowsDirectionalEntry, type RiskSnapshot } from '../lib/risk-engine';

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
