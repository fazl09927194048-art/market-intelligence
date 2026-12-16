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

test('does not fabricate directional votes or non-finite scores when market evidence is absent',async()=>{
 const {runAnalystBrain}=await import('../lib/analyst-brain');
 const data:any={
  symbol:'BTCUSDT',
  spot:{price:null,candles:[],orderBook:{bids:[],asks:[],lastUpdateId:null},trades:[]},
  futures:{price:null,candles:[],orderBook:{bids:[],asks:[],lastUpdateId:null},trades:[],fundingRate:null,fundingTime:null,openInterest:null,openInterestTime:null,liquidations:[]},
  microstructure:{spreadPct:null,orderBookImbalance:null,buyNotional:0,sellNotional:0,deltaNotional:0,tradeCount:0,liquidationBuyNotional:0,liquidationSellNotional:0,liquidationNetNotional:0},
  derivatives:{basisPct:null},sourceHealth:{},warnings:[],fetchedAt:new Date().toISOString(),
 };
 const technical:any={
  indicators:{ema20:null,ema50:null,sma20:null,rsi14:null,macd:null,macdSignal:null,bollingerUpper:null,bollingerMiddle:null,bollingerLower:null,vwap:null,atr14:null},
  structure:{trend:'UNKNOWN',support:null,resistance:null,higherHighs:false,higherLows:false},
  volatility:{atrPercent:null,realizedPercent:null,regime:'UNKNOWN'},
  liquidity:{bidNotional:0,askNotional:0,imbalance:null,spreadPercent:null},
  divergence:'UNKNOWN',confidence:0,warnings:[],
 };
 const opinions=await runAnalystBrain(data,technical,[]);
 assert.equal(opinions.length,33);
 for(const item of opinions)assert.ok(Number.isFinite(item.score),item.id+' score must be finite');
 for(const id of ['volume','liquidity','futures','oi','correlation','altcoin','funding','orderflow','fibonacci','support','resistance']){
  const item=opinions.find(x=>x.id===id);
  assert.ok(item);
  assert.equal(item.direction,'NEUTRAL',id+' must not invent a directional vote without evidence');
 }
});

test('Spot-only candles and trades cannot generate Futures analyst votes',async()=>{
 const {runAnalystBrain}=await import('../lib/analyst-brain');
 const data:any={
  symbol:'BTCUSDT',
  spot:{price:101,candles:[
   {openTime:1,open:100,high:103,low:99,close:102,volume:10,closeTime:2},
   {openTime:3,open:102,high:105,low:101,close:104,volume:20,closeTime:4},
  ],orderBook:{bids:[{price:100,quantity:10}],asks:[{price:101,quantity:10}],lastUpdateId:1},trades:[{id:1,price:101,quantity:10,time:Date.now(),isBuyerMaker:false}]},
  futures:{price:null,candles:[],orderBook:{bids:[],asks:[],lastUpdateId:null},trades:[],fundingRate:null,fundingTime:null,openInterest:null,openInterestTime:null,liquidations:[]},
  microstructure:{spreadPct:null,orderBookImbalance:null,buyNotional:0,sellNotional:0,deltaNotional:0,tradeCount:0,liquidationBuyNotional:0,liquidationSellNotional:0,liquidationNetNotional:0},
  derivatives:{basisPct:null},sourceHealth:{},warnings:[],fetchedAt:new Date().toISOString(),
 };
 const technical:any={
  indicators:{ema20:104,ema50:100,sma20:102,rsi14:68,macd:2,macdSignal:1,bollingerUpper:110,bollingerMiddle:102,bollingerLower:94,vwap:102,atr14:2},
  structure:{trend:'UP',support:102,resistance:100,higherHighs:true,higherLows:true},
  volatility:{atrPercent:1,realizedPercent:1,regime:'NORMAL'},
  liquidity:{bidNotional:0,askNotional:0,imbalance:0.5,spreadPercent:0.01},
  divergence:'NONE',confidence:85,warnings:[],
 };
 const opinions=await runAnalystBrain(data,technical,[]);
 for(const id of ['volume','orderflow','fibonacci','support','resistance']){
  const item=opinions.find(x=>x.id===id);
  assert.ok(item);
  assert.equal(item.direction,'NEUTRAL',id+' must not treat Spot observations as Futures evidence');
  assert.equal(item.score,0);
 }
});
