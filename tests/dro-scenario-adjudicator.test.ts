import test from 'node:test';
import assert from 'node:assert/strict';
import {assessScenarioCoherence} from '../lib/dro-cognitive-core/scenario-adjudicator';

const bullish=[{id:'bull',probability:62},{id:'base',probability:23},{id:'bear',probability:15}];
const bearish=[{id:'bull',probability:14},{id:'base',probability:24},{id:'bear',probability:62}];

test('aligns a bullish path only when independent family consensus agrees',()=>{
 const result=assessScenarioCoherence({scenarios:bullish,dominant:'bull',consensusDirection:'LONG',action:'LONG'});
 assert.equal(result.ok,true);
 assert.equal(result.status,'ALIGNED');
 assert.equal(result.directionalEdge,47);
});

test('aligns a bearish path only when independent family consensus agrees',()=>{
 const result=assessScenarioCoherence({scenarios:bearish,dominant:'bear',consensusDirection:'SHORT',action:'SHORT'});
 assert.equal(result.ok,true);
 assert.equal(result.status,'ALIGNED');
 assert.equal(result.directionalEdge,-48);
});

test('rejects a bullish proposal when family consensus is bearish',()=>{
 const result=assessScenarioCoherence({scenarios:bullish,dominant:'bull',consensusDirection:'SHORT',action:'LONG'});
 assert.equal(result.ok,false);
 assert.equal(result.status,'CONFLICT');
 assert.ok(result.reasons.some(x=>x.includes('family consensus conflicts')));
});

test('rejects probability totals that do not sum to one hundred',()=>{
 const result=assessScenarioCoherence({scenarios:[{id:'bull',probability:70},{id:'base',probability:20},{id:'bear',probability:20}],dominant:'bull',consensusDirection:'LONG',action:'LONG'});
 assert.equal(result.ok,false);
 assert.equal(result.status,'INSUFFICIENT');
 assert.equal(result.entropy,null);
});

test('rejects duplicate scenario paths and non-finite weights',()=>{
 const duplicate=assessScenarioCoherence({scenarios:[{id:'bull',probability:50},{id:'bull',probability:30},{id:'bear',probability:20}],dominant:'bull',consensusDirection:'LONG',action:'LONG'});
 const nonFinite=assessScenarioCoherence({scenarios:[{id:'bull',probability:NaN},{id:'base',probability:30},{id:'bear',probability:20}],dominant:'bull',consensusDirection:'LONG',action:'LONG'});
 assert.equal(duplicate.ok,false);
 assert.equal(nonFinite.ok,false);
});

test('explicit no-trade never requires directional scenario approval',()=>{
 const result=assessScenarioCoherence({scenarios:[],dominant:'',consensusDirection:'NEUTRAL',action:'NO_TRADE'});
 assert.equal(result.ok,true);
 assert.equal(result.status,'INSUFFICIENT');
});
