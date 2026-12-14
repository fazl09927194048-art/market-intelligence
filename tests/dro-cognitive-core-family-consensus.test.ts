import test from 'node:test';
import assert from 'node:assert/strict';
import {synthesizeFamilyConsensus} from '../lib/dro-cognitive-core/family-consensus';
import type {AnalystOpinion} from '../lib/analyst-brain';

function op(id:string,score:number,confidence=90):AnalystOpinion {
 return {id,name:id,thesis:'test',direction:score>=25?'LONG':score<=-25?'SHORT':'NEUTRAL',score,confidence,evidence:[],conflicts:[],independentMethod:'test'};
}

test('collapses correlated analysts into one evidence-family vote',()=>{
 const result=synthesizeFamilyConsensus([op('trend',70),op('structure',80),op('momentum',65),op('volume',55)]);
 assert.equal(result.activeFamilies,3);
 const structure=result.families.find(x=>x.family==='price_structure');
 assert.ok(structure);
 assert.deepEqual(structure.analystIds.sort(),['structure','trend']);
});

test('weighted median limits the impact of one extreme opposing family',()=>{
 const result=synthesizeFamilyConsensus([op('trend',75),op('structure',75),op('momentum',70),op('volume',65),op('swing',60),op('news',-100)]);
 assert.equal(result.direction,'LONG');
 assert.ok(result.score>=25);
 assert.ok(result.dissent.some(x=>x.family==='news_macro'));
});

test('calibrated confidence falls when independent families disagree',()=>{
 const aligned=synthesizeFamilyConsensus([op('trend',70),op('momentum',65),op('volume',60),op('news',55)]);
 const mixed=synthesizeFamilyConsensus([op('trend',70),op('momentum',65),op('volume',60),op('news',-55)]);
 assert.ok(mixed.agreement<aligned.agreement);
 assert.ok(mixed.confidence<aligned.confidence);
});

test('neutral-only evidence cannot manufacture directional confidence',()=>{
 const result=synthesizeFamilyConsensus([op('trend',0),op('momentum',0),op('volume',0)]);
 assert.equal(result.direction,'NEUTRAL');
 assert.equal(result.confidence,0);
 assert.equal(result.agreement,0);
});
