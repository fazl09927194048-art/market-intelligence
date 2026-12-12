import test from 'node:test';
import assert from 'node:assert/strict';
import {synthesizeOpinions, type AnalystOpinion} from '../lib/analyst-brain';

function opinion(id:string,direction:AnalystOpinion['direction'],score:number,confidence:number,weight=1):AnalystOpinion{
 return {id,name:id,thesis:'test',direction,score,confidence,evidence:[],conflicts:[],independentMethod:'test',memory:{observations:0,evaluatedPredictions:0,winRate:null,averageReturnPct:null,currentWeight:weight,recentLessons:[]}};
}

test('applies each analyst performance weight once in the consensus score',()=>{
 const result=synthesizeOpinions([
  opinion('trend','LONG',80,100,1.25),
  opinion('momentum','SHORT',-40,100,0.75),
 ]);
 assert.equal(result.score,35);
 assert.equal(result.direction,'LONG');
 assert.equal(result.reliability,1);
});

test('weights directional agreement by confidence and analyst reliability',()=>{
 const result=synthesizeOpinions([
  opinion('trend','LONG',70,100,1.2),
  opinion('momentum','SHORT',-70,50,0.8),
  opinion('risk','NEUTRAL',0,100,1),
 ]);
 assert.equal(result.long,1);
 assert.equal(result.short,1);
 assert.equal(result.agreement,46);
});

test('excludes critic and verifier from directional consensus',()=>{
 const result=synthesizeOpinions([
  opinion('trend','LONG',60,100,1),
  opinion('critic','SHORT',-100,100,1.45),
  opinion('verifier','SHORT',-100,100,1.45),
 ]);
 assert.equal(result.score,60);
 assert.equal(result.direction,'LONG');
 assert.equal(result.long,1);
 assert.equal(result.short,0);
});

test('does not let the consensus meta-role vote on its own result',()=>{
 const result=synthesizeOpinions([
  opinion('trend','LONG',60,100,1),
  opinion('consensus','SHORT',-100,100,1.45),
 ]);
 assert.equal(result.score,60);
 assert.equal(result.direction,'LONG');
 assert.equal(result.short,0);
});
