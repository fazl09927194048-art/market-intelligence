import test from 'node:test';
import assert from 'node:assert/strict';
import {buildEvidencePacket} from '../lib/dro-cognitive-core/evidence-registry';
import {synthesizeFamilyConsensus} from '../lib/dro-cognitive-core/family-consensus';
import {buildCriticReport} from '../lib/dro-cognitive-core/critic';
import {verifyCognitiveDecision} from '../lib/dro-cognitive-core/verifier';
import type {AnalystOpinion} from '../lib/analyst-brain';
const now=Date.parse('2026-12-13T00:00:00Z');
function op(id:string,score:number,confidence=90):AnalystOpinion{return{id,name:id,thesis:'test',direction:score>=25?'LONG':score<=-25?'SHORT':'NEUTRAL',score,confidence,evidence:[],conflicts:[],independentMethod:'test'};}
function packet(blocked=false){return buildEvidencePacket(blocked?[]:[{key:'futures.ohlcv',source:'binance',providerId:'binance',symbol:'BTCUSDT',observedAt:now-1000,receivedAt:now,value:{close:90000},sourceStatus:'healthy'}],'BTCUSDT','1m',{nowMs:now,requiredKeys:blocked?['futures.ohlcv']:[]});}
test('critic raises a high-severity challenge when critical evidence is missing',()=>{const p=packet(true),ops=[op('trend',70)],c=synthesizeFamilyConsensus(ops),report=buildCriticReport(ops,p,c);assert.equal(report.veto,true);assert.equal(report.status,'CHALLENGE');assert.ok(report.challenges.some(x=>x.code==='CRITICAL_EVIDENCE_MISSING'));});
test('critic identifies a narrow evidence-family decision',()=>{const p=packet(),ops=[op('trend',70),op('structure',65),op('breakout',55)],c=synthesizeFamilyConsensus(ops),report=buildCriticReport(ops,p,c);assert.ok(report.challenges.some(x=>x.code==='LOW_FAMILY_DIVERSITY'));});
test('verifier rejects trade proposal with insufficient family diversity',()=>{const p=packet(),ops=[op('trend',70)],c=synthesizeFamilyConsensus(ops),critic=buildCriticReport(ops,p,c),v=verifyCognitiveDecision({packet:p,opinions:ops,consensus:c,critic,action:'LONG'});assert.equal(v.status,'REJECTED');assert.ok(v.checks.some(x=>x.code==='FAMILY_DIVERSITY'&&!x.passed));});
test('verifier rejects a trade that contradicts family consensus',()=>{const p=packet(),ops=[op('trend',70),op('momentum',60)],c=synthesizeFamilyConsensus(ops),critic=buildCriticReport(ops,p,c),v=verifyCognitiveDecision({packet:p,opinions:ops,consensus:c,critic,action:'SHORT'});assert.equal(v.veto,true);assert.ok(v.checks.some(x=>x.code==='CONSENSUS_DIRECTION'&&!x.passed));});
test('NO_TRADE is allowed as a safe abstention even when market coverage is narrow',()=>{const p=packet(),ops=[op('trend',70)],c=synthesizeFamilyConsensus(ops),critic=buildCriticReport(ops,p,c),v=verifyCognitiveDecision({packet:p,opinions:ops,consensus:c,critic,action:'NO_TRADE'});assert.equal(v.status,'VERIFIED');assert.equal(v.ok,true);});
