import type { AdvancedMarketData } from './market-advanced';
import type { TechnicalAnalysis } from './technical';
import type { NewsItem } from './news-intelligence';
import { ANALYSTS } from './analysts';
import { buildMemoryContext, initializePersistentMemory, getAdaptiveAnalystWeight } from './analyst-memory';
import { detectMarketRegime } from './market-regime';
import { isChartVisionDirectionallyEligible, type ChartVisionContext } from './signal';

export type AnalystOpinion = { id:string; name:string; thesis:string; direction:'LONG'|'SHORT'|'NEUTRAL'; score:number; confidence:number; evidence:string[]; conflicts:string[]; independentMethod:string; memory?:{observations:number;evaluatedPredictions:number;winRate:number|null;averageReturnPct:number|null;currentWeight:number;confidenceReliability?:number;brierScore?:number|null;calibrationError?:number|null;recentLessons:string[]}; evidenceStatus?:'READY'|'NO_DATA'; evidenceIds?:string[]; missingEvidence?:string[]; };
const clamp=(x:number,a:number,b:number)=>Math.max(a,Math.min(b,x));
const dir=(s:number):AnalystOpinion['direction']=>s>=25?'LONG':s<=-25?'SHORT':'NEUTRAL';

export async function runAnalystBrain(data:AdvancedMarketData, t:TechnicalAnalysis, news:NewsItem[], interval='15m', vision?:ChartVisionContext|null):Promise<AnalystOpinion[]>{
  await initializePersistentMemory();
  const r=t.indicators.rsi14??50, ema20=t.indicators.ema20, ema50=t.indicators.ema50, macd=t.indicators.macd, ms=t.indicators.macdSignal;
  const imb=t.liquidity.imbalance, funding=data.futures.fundingRate, candles=data.futures.candles.length?data.futures.candles:data.spot.candles;
  const last=candles.at(-1), prev=candles.at(-2); const volRatio=last&&prev&&prev.volume>0?last.volume/prev.volume:null;
  const newsScore=news.reduce((s,n)=>s+(n.sentiment==='BULLISH'?1:n.sentiment==='BEARISH'?-1:0)*(n.impact==='BREAKING'?3:n.impact==='HIGH'?2:1)*n.credibility,0);
  const base=(ema20!==null&&ema50!==null?(ema20>ema50?18:-18):0)+(macd!==null&&ms!==null?(macd>ms?12:-12):0);
  const regimeSnapshot=detectMarketRegime(data,t);
  const regime=regimeSnapshot.regime;
  const opinions=ANALYSTS.map(a=>{
    const memory=buildMemoryContext(a.id,`${data.symbol} ${regime} ${a.specialty}`,data.symbol,regime,interval);
    let s=0, evidence:string[]=[], conflicts:string[]=[], method='independent rule set';
    switch(a.id){
      case 'trend': s=t.structure.trend==='UP'?65:t.structure.trend==='DOWN'?-65:0; method='multi-factor trend regime'; break;
      case 'momentum': s=(r-50)*1.5+(macd!==null&&ms!==null?(macd>ms?20:-20):0); method='RSI momentum + MACD confirmation'; break;
      case 'volatility': s=t.volatility.regime==='HIGH'?0:t.structure.trend==='UP'?20:t.structure.trend==='DOWN'?-20:0; method='volatility-adjusted directional filter'; break;
      case 'volume': if(last&&volRatio!==null){s=(volRatio-1)*40+(last.close>last.open?18:-18);}else{conflicts.push('Volume analyst has insufficient candle/volume history; no directional score is assigned.');} method='volume expansion and candle pressure'; break;
      case 'liquidity': if(imb===null){conflicts.push('Order-book imbalance is unavailable; liquidity direction is not inferred.');}else{s=imb*100;} method='order-book imbalance and spread'; break;
      case 'futures': if(funding===null){conflicts.push('Funding-rate data is unavailable.');}else{s=funding>0.0008?-18:funding< -0.0008?18:0;} conflicts.push('Open-interest change history is not connected; current open interest is not treated as directional evidence.'); method='funding-rate crowding filter; OI trend unavailable'; break;
      case 'structure': s=(t.structure.higherHighs?30:0)+(t.structure.higherLows?30:0)-(t.structure.trend==='DOWN'?60:0); method='swing high/low structure'; break;
      case 'breakout': if(last&&t.indicators.bollingerUpper!==null&&t.indicators.bollingerLower!==null&&volRatio!==null){s=last.close>t.indicators.bollingerUpper&&volRatio>1.2?55:last.close<t.indicators.bollingerLower&&volRatio>1.2?-55:0;}else{conflicts.push('Breakout confirmation lacks validated Bollinger or volume history.');} method='range escape + volume confirmation'; break;
      case 'mean-reversion': s=r>70?-45:r<30?45:0; method='extreme oscillator reversion'; break;
      case 'scalp': s=(imb??0)*70+(r-50)*0.8; if(imb===null)conflicts.push('Order-book imbalance is unavailable for the scalp view.'); method='microstructure momentum'; break;
      case 'swing': s=base+(t.structure.trend==='UP'?25:t.structure.trend==='DOWN'?-25:0); method='multi-horizon trend confluence'; break;
      case 'risk': s=(Math.abs(Number(imb)||0)>0.25)||t.volatility.regime==='HIGH'?0:base*0.6; if(imb===null)conflicts.push('Order-book risk context is unavailable.'); method='risk-adjusted opportunity filter'; break;
      case 'sentiment': s=clamp(newsScore*12,-70,70); method='weighted news sentiment'; break;
      case 'news': s=clamp(newsScore*15,-80,80); method='source-weighted news impact'; break;
      case 'event': s=clamp(news.filter(n=>n.impact==='BREAKING').reduce((x,n)=>x+(n.sentiment==='BULLISH'?1:n.sentiment==='BEARISH'?-1:0)*n.credibility,0)*35,-80,80); method='breaking-event transmission'; break;
      case 'macro': s=news.some(n=>/rate|fed|inflation|recession|sanction/i.test(n.title))?newsScore*10:0; method='macro headline sensitivity'; break;
      case 'correlation': s=0; conflicts.push('Cross-asset correlation and market-breadth inputs are not connected; no proxy vote is generated.'); method='cross-asset correlation unavailable'; break;
      case 'btc': s=data.symbol.startsWith('BTC')?base+(imb??0)*30:0; if(data.symbol.startsWith('BTC')&&imb===null)conflicts.push('BTC order-book imbalance is unavailable.'); method='BTC-specific price structure'; break;
      case 'eth': s=data.symbol.startsWith('ETH')?base+(imb??0)*30:0; if(data.symbol.startsWith('ETH')&&imb===null)conflicts.push('ETH order-book imbalance is unavailable.'); method='ETH-specific price structure'; break;
      case 'altcoin': s=0; if(!/^(BTC|ETH)/.test(data.symbol))conflicts.push('Relative altcoin strength and breadth data are not connected.'); method='relative altcoin strength unavailable'; break;
      case 'onchain': s=0; method='on-chain evidence gate; unavailable data produces no invented opinion'; break;
      case 'funding': if(funding===null){conflicts.push('Funding-rate history is unavailable.');}else{s=clamp(-funding*50000,-70,70);} method='funding contrarian snapshot model'; break;
      case 'oi': s=0; conflicts.push(data.futures.openInterest===null?'Open-interest snapshot is unavailable.':'Only the current open-interest snapshot is available; no change/acceleration series is connected.'); method='open-interest change unavailable'; break;
      case 'liquidation': { const feedHealth=data.sourceHealth['Binance Futures Liquidations']; if(feedHealth!=='healthy'){s=0;conflicts.push('Live liquidation stream is unavailable; no liquidation-based directional score is claimed.');method='liquidation feed unavailable — neutral/no-data';}else{const buy=data.futures.liquidations.filter(x=>x.side==='BUY').reduce((a,x)=>a+x.price*x.quantity,0), sell=data.futures.liquidations.filter(x=>x.side==='SELL').reduce((a,x)=>a+x.price*x.quantity,0); s=(sell-buy)/(sell+buy||1)*80; method='liquidation pressure balance';} break; }
      case 'orderflow': { const flowTrades=data.futures.trades.length?data.futures.trades:data.spot.trades; if(!flowTrades.length){conflicts.push('No validated recent trades are available for order-flow analysis.');}else{const buys=flowTrades.filter(x=>!x.isBuyerMaker).reduce((a,x)=>a+x.price*x.quantity,0), sells=flowTrades.filter(x=>x.isBuyerMaker).reduce((a,x)=>a+x.price*x.quantity,0); s=(buys-sells)/(buys+sells||1)*80;} method='aggressive trade-flow balance'; break; }
      case 'pattern': { const body=last?last.close-last.open:0; const range=last?last.high-last.low:0; s=range?body/range*60:0; method='candle anatomy and rejection'; break; }
      case 'fibonacci': { if(candles.length<2){conflicts.push('Insufficient swing history for Fibonacci retracement.');}else{const sample=candles.slice(-50),hi=Math.max(...sample.map(x=>x.high)),lo=Math.min(...sample.map(x=>x.low)),p=data.futures.price??data.spot.price??0;const mid=hi-(hi-lo)*0.618;if(Number.isFinite(mid)&&p>0)s=p>mid?20:-20;} method='swing-range retracement model'; break; }
      case 'support': { const p=data.futures.price??data.spot.price??0; if(t.structure.support!==null&&p>0)s=p<=t.structure.support*1.01?25:0;else conflicts.push('Validated support level is unavailable.'); method='support proximity and reaction'; break; }
      case 'resistance': { const p=data.futures.price??data.spot.price??0; if(t.structure.resistance!==null&&p>0)s=p>=t.structure.resistance*0.99?-25:0;else conflicts.push('Validated resistance level is unavailable.'); method='resistance proximity and rejection'; break; }
      case 'forecast': s=base+(r-50)*0.5; method='scenario probability synthesis'; break;
      case 'critic': s=0; conflicts.push('Critic does not generate a directional bias; it searches for disagreement.'); method='adversarial contradiction search'; break;
      case 'verifier': s=0; conflicts.push(`Data coverage ${t.confidence}% and ${candles.length} candles verified.`); method='data integrity verification'; break;
      case 'consensus': s=0; conflicts.push('Consensus is a meta-role; final direction is calculated by synthesizeOpinions and this role is excluded from voting.'); method='non-voting consensus meta-role'; break;
    }
    const rawScoreBeforeVision=s;
    const visionDirection=vision?.direction==='BULLISH'?'LONG':vision?.direction==='BEARISH'?'SHORT':'NEUTRAL';
    const visionConfidence=clamp(Number(vision?.confidence??0),0,100);
    const visionDirectionEligible=isChartVisionDirectionallyEligible(vision);
    if(visionDirectionEligible){
      const familyVisual=['trend','structure','support','resistance','pattern','breakout','fibonacci'].includes(a.id)?0.22:['volume','liquidity','orderflow'].includes(a.id)?0.14:0.06;
      const visualSigned=(visionDirection==='LONG'?1:-1)*visionConfidence*familyVisual;
      s += visualSigned;
    }
    if(vision?.available===false && a.id==='verifier') conflicts.push('Semantic chart vision is unavailable; no visual facts were promoted to verified evidence.');
    if(visionDirectionEligible && a.id==='critic' && Math.abs(rawScoreBeforeVision)>20 && ((rawScoreBeforeVision>0)!==(visionDirection==='LONG'))) conflicts.push('Visual evidence conflicts with the analyst\'s deterministic directional evidence.');
    const effectiveWeight=memory.effectiveWeight;
    evidence.push(`Adaptive weighting: ${regimeSnapshot.regime} × symbol/timeframe performance, recency and sample-size gate.`);
    // Keep the analyst opinion raw. Adaptive performance weighting is applied once in consensus/audit.
    if (memory.profile.evaluatedPredictions>=20) evidence.push(`Historical performance weight: ${effectiveWeight.toFixed(3)}.`);
    if (memory.profile.evaluatedPredictions>=12 && effectiveWeight!==memory.profile.currentWeight) evidence.push(`Regime-aware adjustment active for ${regime}: ${effectiveWeight.toFixed(3)}.`);
    if (memory.memories.length) evidence.push(`Retrieved ${memory.memories.length} relevant memory records for ${data.symbol}.`);
    if (memory.profile.recentLessons.length) evidence.push(`Relevant lessons retained: ${memory.profile.recentLessons.slice(-3).join(' | ')}`);
    if(t.volatility.regime==='HIGH'&&Math.abs(s)>30) conflicts.push('High volatility reduces confidence.');
    if(news.some(n=>n.impact==='BREAKING')) conflicts.push('Breaking news can invalidate technical assumptions.');
    if(vision?.available){
      evidence.push(`Visual evidence packet received: ${visionDirection} at ${visionConfidence}% confidence, quality ${Number(vision.visualQuality??0)}%.`);
      if(vision.timeframe) evidence.push(`Image timeframe observed: ${vision.timeframe}.`);
      if(vision.marketStructure) evidence.push(`Image market structure: ${vision.marketStructure}.`);
      if(vision.indicatorContext) evidence.push(`Visible indicators: ${vision.indicatorContext}.`);
      if(vision.patterns?.length) evidence.push(`Visible patterns: ${vision.patterns.slice(0,4).join(', ')}.`);
    }
    evidence.push(method);
    const confidence=clamp(Math.round(45+Math.abs(s)*0.55+(t.confidence-75)*0.25-conflicts.length*5),0,96);
    return {id:a.id,name:a.name,thesis:`Independent ${a.specialty} view using ${method}. Adaptive weight ${effectiveWeight.toFixed(3)}.`,direction:dir(s),score:Math.round(clamp(s,-100,100)),confidence,evidence,conflicts,independentMethod:method,memory:{observations:memory.profile.observations,evaluatedPredictions:memory.profile.evaluatedPredictions,winRate:memory.profile.winRate,averageReturnPct:memory.profile.averageReturnPct,currentWeight:effectiveWeight,confidenceReliability:memory.profile.confidenceReliability,brierScore:memory.profile.brierScore,calibrationError:memory.profile.calibrationError,recentLessons:memory.profile.recentLessons}};
  });
  // Prediction persistence is centralized in intelligence-loop after the execution price is known.
  // Saving here first would create an entry without entryPrice and block the later evaluable record.
  return opinions;
}

export function buildDecisionAudit(opinions:AnalystOpinion[], scenarios?:{dominant:string;scenarios?:Array<{id:string;probability:number}>}){
  const usable=opinions.filter(x=>!['critic','verifier','consensus'].includes(x.id));
  const families:Record<string,string[]>={trend:['trend','structure','support','resistance'],momentum:['momentum','rsi'],derivatives:['futures','funding','oi','liquidation','orderflow'],flow:['volume','liquidity'],patterns:['pattern','breakout','fibonacci'],forecast:['forecast','volatility'],news:['news','event','sentiment'],macro:['macro','correlation'],assets:['btc','eth','altcoin'],execution:['scalp','swing','mean-reversion'],risk:['risk']};
  const familyImpact=Object.entries(families).map(([family,ids])=>{const xs=usable.filter(x=>ids.includes(x.id));const weight=xs.reduce((s,x)=>s+Math.abs(x.score)*(x.confidence/100)*(x.memory?.currentWeight??1),0);const signed=xs.reduce((s,x)=>s+x.score*(x.confidence/100)*(x.memory?.currentWeight??1),0);return {family,analysts:xs.length,impact:Number(weight.toFixed(2)),signed:Number(signed.toFixed(2))};}).filter(x=>x.analysts);
  const evidence=usable.flatMap(x=>x.evidence.map(e=>({analyst:x.id,evidence:e}))).slice(0,60);
  const conflicts=usable.flatMap(x=>x.conflicts.map(conflict=>({analyst:x.id,conflict}))).slice(0,40);
  const byDirection={LONG:usable.filter(x=>x.direction==='LONG').length,SHORT:usable.filter(x=>x.direction==='SHORT').length,NEUTRAL:usable.filter(x=>x.direction==='NEUTRAL').length};
  const strongest=[...usable].sort((a,b)=>Math.abs(b.score)*b.confidence-Math.abs(a.score)*a.confidence).slice(0,8).map(x=>({id:x.id,direction:x.direction,score:x.score,confidence:x.confidence,weight:x.memory?.currentWeight??1}));
  const contradictions=usable.filter(x=>x.direction!=='NEUTRAL').filter(x=>usable.some(y=>y.direction!==x.direction&&y.direction!=='NEUTRAL')).length;
  return {coverage:usable.length,directions:byDirection,familyImpact,strongest,contradictions,evidence,conflicts,dominantScenario:scenarios?.dominant??null,scenarioProbabilities:scenarios?.scenarios?.map(s=>({id:s.id,probability:s.probability}))??[]};
}

export function synthesizeOpinions(opinions:AnalystOpinion[],symbol?:string,regime?:string,interval?:string){
  const usable=opinions.filter(x=>!['critic','verifier','consensus'].includes(x.id));
  const rows=usable.map(x=>{
    const analystWeight=clamp(Number(x.memory?.currentWeight??getAdaptiveAnalystWeight(x.id,regime,symbol,interval)),0.55,1.45);
    const confidenceWeight=clamp(Number(x.confidence)||0,0,100)/100*analystWeight;
    return {opinion:x,analystWeight,confidenceWeight};
  });
  const totalWeight=rows.reduce((sum,row)=>sum+row.confidenceWeight,0);
  const score=totalWeight>0?rows.reduce((sum,row)=>sum+row.opinion.score*row.confidenceWeight,0)/totalWeight:0;
  const long=usable.filter(x=>x.direction==='LONG').length, short=usable.filter(x=>x.direction==='SHORT').length;
  const longWeight=rows.filter(row=>row.opinion.direction==='LONG').reduce((sum,row)=>sum+row.confidenceWeight,0);
  const shortWeight=rows.filter(row=>row.opinion.direction==='SHORT').reduce((sum,row)=>sum+row.confidenceWeight,0);
  const agreement=Math.round((Math.max(longWeight,shortWeight)/Math.max(totalWeight,1e-9))*100);
  const reliability=rows.length?rows.reduce((sum,row)=>sum+row.analystWeight,0)/rows.length:1;
  const calibrated=agreement*0.35+Math.abs(score)*0.55+Math.max(0,Math.min(100,(reliability-0.55)/0.9*100))*0.10;
  return {direction:score>=25?'LONG':score<=-25?'SHORT':'NEUTRAL',score:Math.round(score),confidence:Math.round(Math.min(96,calibrated)),agreement,long,short,reliability:Number(reliability.toFixed(3)),dissent:rows.filter(row=>Math.abs(row.opinion.score-score)>45).sort((a,b)=>b.opinion.confidence-a.opinion.confidence).slice(0,8).map(row=>({id:row.opinion.id,direction:row.opinion.direction,score:row.opinion.score,confidence:row.opinion.confidence,weight:row.analystWeight}))};
}
