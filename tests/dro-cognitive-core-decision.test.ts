import test from 'node:test';
import assert from 'node:assert/strict';
import {buildEvidencePacket} from '../lib/dro-cognitive-core/evidence-registry';
import {evaluateCognitiveDecision} from '../lib/dro-cognitive-core/decision-packet';
import type {AnalystOpinion} from '../lib/analyst-brain';
const now=Date.parse('2026-12-13T00:00:00Z');
function op(id:string,score:number):AnalystOpinion{return{id,name:id,thesis:'test',direction:score>=25?'LONG':score<=-25?'SHORT':'NEUTRAL',score,confidence:90,evidence:[],conflicts:[],independentMethod:'test'};}
function makePacket(){return buildEvidencePacket([{key:'futures.ohlcv',source:'binance-klines',symbol:'BTCUSDT',observedAt:now-1000,receivedAt:now,value:{close:90000},sourceStatus:'healthy'},{key:'futures.trades',source:'coinalyze-trades',symbol:'BTCUSDT',observedAt:now-900,receivedAt:now,value:{price:90000},sourceStatus:'healthy'},{key:'futures.volume',source:'coinbase-volume',symbol:'BTCUSDT',observedAt:now-800,receivedAt:now,value:12,sourceStatus:'healthy'}],'BTCUSDT','1m',{nowMs:now});}
test('creates an auditable proposal and records evidence IDs',()=>{const p=makePacket(),d=evaluateCognitiveDecision({packet:p,opinions:[op('trend',70),op('momentum',65)],proposedAction:'LONG',nowMs:now});assert.equal(d.version,'dro-decision-v1');assert.equal(d.approvedAction,'LONG');assert.equal(d.governanceStatus,'APPROVED');assert.equal(d.evidenceIds.length,3);});
test('vetoes a trade proposal when the evidence packet is blocked',()=>{const p=buildEvidencePacket([],'BTCUSDT','1m',{nowMs:now,requiredKeys:['futures.price']}),d=evaluateCognitiveDecision({packet:p,opinions:[op('trend',70),op('momentum',65)],proposedAction:'LONG',nowMs:now});assert.equal(d.approvedAction,'NO_TRADE');assert.equal(d.governanceStatus,'VETOED');assert.ok(d.abstentionReasons.length>0);});
test('keeps an explicit NO_TRADE proposal as an abstention',()=>{const d=evaluateCognitiveDecision({packet:makePacket(),opinions:[op('trend',70)],proposedAction:'NO_TRADE',nowMs:now});assert.equal(d.approvedAction,'NO_TRADE');assert.equal(d.governanceStatus,'ABSTAINED');});
test('does not claim to execute or mutate a trade',()=>{const d=evaluateCognitiveDecision({packet:makePacket(),opinions:[op('trend',70),op('momentum',65)],proposedAction:'LONG',nowMs:now});assert.equal('orderId' in d,false);assert.equal('executed' in d,false);});
