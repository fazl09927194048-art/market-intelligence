import test from 'node:test';
import assert from 'node:assert/strict';
import {getAnalystProfile,remember,recordAnalystOutcome} from '../lib/analyst-memory';

function addPrediction(analystId:string,confidence:number,outcome:'WIN'|'LOSS',index:number){
 const prediction=remember({analystId,kind:'PREDICTION',symbol:'BTCUSDT',regime:'TREND_UP',summary:'LONG prediction',evidence:['interval:15m'],tags:['LONG','interval:15m'],confidence});
 recordAnalystOutcome(analystId,'BTCUSDT','TREND_UP',outcome,outcome==='WIN'?1:-1,'calibration test',prediction.id,'15m');
}

test('outcome-linked Brier score rewards confidence aligned with realized outcomes',()=>{
 const good='calibration-good-'+Date.now();
 const poor='calibration-poor-'+Date.now();
 addPrediction(good,90,'WIN',0);
 addPrediction(poor,90,'LOSS',0);
 const goodProfile=getAnalystProfile(good);
 const poorProfile=getAnalystProfile(poor);
 assert.ok(goodProfile.brierScore!==null&&goodProfile.brierScore!==undefined);
 assert.ok(poorProfile.brierScore!==null&&poorProfile.brierScore!==undefined);
 assert.ok(goodProfile.brierScore<poorProfile.brierScore);
 assert.ok(goodProfile.confidenceReliability>poorProfile.confidenceReliability);
});

test('unlinked manual outcomes do not fabricate a confidence calibration sample',()=>{
 const analystId='calibration-unlinked-'+Date.now();
 recordAnalystOutcome(analystId,'BTCUSDT','TREND_UP','WIN',1,'manual result');
 const profile=getAnalystProfile(analystId);
 assert.equal(profile.brierScore,null);
 assert.equal(profile.calibrationError,null);
});
