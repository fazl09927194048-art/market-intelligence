import { createHash } from 'node:crypto';
import { getMarkets } from '@/lib/market';
import { getAdvancedMarketData, applySynchronizedFuturesDepth } from '@/lib/market-advanced';
import { analyzeTechnical } from '@/lib/technical';
import { analyzeChartPatterns } from '@/lib/chart-patterns';
import { buildSignal, buildForecast, applyChartVision, type ChartVisionContext } from '@/lib/signal';
import { assessRisk, riskAllowsDirectionalEntry } from '@/lib/risk-engine';
import { enrichNews, detectEvents, type NewsItem } from '@/lib/news-intelligence';
import { assessEventReaction } from '@/lib/event-reaction';
import { analyzeMultiTimeframe } from '@/lib/multi-timeframe';
import { runAnalystBrain, synthesizeOpinions, buildDecisionAudit } from '@/lib/analyst-brain';
import { normalizeChartContext, normalizeInterval, type ChartContext } from '@/lib/chart-context';
import { recordForecastSnapshot } from '@/lib/forecast-snapshots';
import { buildScenarios } from '@/lib/scenario-engine';
import { evaluateInvalidation } from '@/lib/invalidation-engine';
import { buildDecisionTrace } from '@/lib/decision-trace';
import { initializePersistentMemory, rememberAnalystOpinions, evaluateMaturedPredictions, getStrategyTrackRecords } from '@/lib/analyst-memory';
import { detectMarketRegime } from '@/lib/market-regime';
import { analyzeLiquidityBrain } from '@/lib/liquidity-brain';
import { getActiveStrategy } from '@/lib/strategy-evolution';
import { buildMarketEvidencePacket, applyAnalystEvidenceContracts } from '@/lib/dro-cognitive-core/market-evidence-adapter';
import { synthesizeFamilyConsensus } from '@/lib/dro-cognitive-core/family-consensus';
import { evaluateCognitiveDecision } from '@/lib/dro-cognitive-core/decision-packet';
import { selectAdaptiveStrategy } from '@/lib/dro-cognitive-core/adaptive-strategy-router';
import { buildDerivativesPressureSnapshot } from '@/lib/dro-cognitive-core/derivatives-pressure-service';
import { analyzeDerivativesPressure, type DerivativesPressureReport } from '@/lib/dro-cognitive-core/derivatives-pressure-analyzer';
import { loadStoredHistoricalFuturesOpenInterest } from '@/lib/historical-futures-open-interest';
import { buildChartContextCacheKey } from '@/lib/dro-cycle-cache-identity';
import { createBoundedScheduler } from '@/lib/dro-analysis-scheduler';
import { loadStoredFuturesDepthBook } from '@/lib/dro-futures-depth-store';
import { assessFuturesCandleFreshness } from '@/lib/futures-candle-freshness';

type Story = { title: string; source: string; publishedAt: string; url: string; category: string };
const FEEDS = [
  { url: 'https://www.coindesk.com/arc/outboundfeeds/rss/', category: 'CRYPTO', source: 'CoinDesk' },
  { url: 'https://www.cnbc.com/id/100003114/device/rss/rss.html', category: 'MARKETS', source: 'CNBC' },
  { url: 'https://cointelegraph.com/rss', category: 'CRYPTO', source: 'Cointelegraph' },
  { url: 'https://cryptoslate.com/feed/', category: 'CRYPTO', source: 'CryptoSlate' },
  { url: 'https://bitcoinmagazine.com/.rss/full/', category: 'CRYPTO', source: 'Bitcoin Magazine' },
  { url: 'https://decrypt.co/feed', category: 'CRYPTO', source: 'Decrypt' },
  { url: 'https://finance.yahoo.com/news/rssindex', category: 'MARKETS', source: 'Yahoo Finance' },
  { url: 'https://feeds.bbci.co.uk/news/business/rss.xml', category: 'MACRO', source: 'BBC Business' },
] as const;
const NEWS_TIMEOUT_MS = 4_000;
const NEWS_CACHE_TTL_MS = 20_000;
const CYCLE_CACHE_TTL_MS = 8_000;
let newsCache: { at: number; data: NewsItem[] } | null = null;
let newsInFlight: Promise<NewsItem[]> | null = null;
const cycleCache=new Map<string,{at:number;result:Awaited<ReturnType<typeof runCycleInternal>>}>();

function clean(value: string): string { return value.replace(/<!\[CDATA\[/g, '').replace(/\]\]>/g, '').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/<[^>]+>/g, '').trim(); }
function parse(xml: string, category: string, source: string): Story[] { return [...xml.matchAll(/<item[\s\S]*?<\/item>/gi)].slice(0, 30).map(block => { const item = block[0]; const get = (tag: string) => clean(item.match(new RegExp(`<${tag}[^>]*>([\\s\\S]*?)</${tag}>`, 'i'))?.[1] ?? ''); const published = get('pubDate') || get('published') || get('updated'); const parsedDate = published ? Date.parse(published) : NaN; return { title: get('title'), url: get('link') || get('guid'), source, category, publishedAt: Number.isNaN(parsedDate) ? new Date().toISOString() : new Date(parsedDate).toISOString() }; }).filter(story => story.title.length > 0 && story.url.length > 0); }
async function loadNews(): Promise<NewsItem[]> {
  const now=Date.now();
  if(newsCache&&now-newsCache.at<NEWS_CACHE_TTL_MS)return newsCache.data;
  if(newsInFlight)return newsInFlight;
  newsInFlight=(async()=>{
    const results=await Promise.allSettled(FEEDS.map(async feed=>{
      const controller=new AbortController();
      const timer=setTimeout(()=>controller.abort(),NEWS_TIMEOUT_MS);
      try{
        const response=await fetch(feed.url,{headers:{'User-Agent':'MarketIntelligence/1.0 (+live-news)'},cache:'no-store',signal:controller.signal});
        if(!response.ok)throw new Error(`${feed.source}:${response.status}`);
        return parse(await response.text(),feed.category,feed.source);
      }finally{clearTimeout(timer);}
    }));
    const data=enrichNews(results.flatMap(result=>result.status==='fulfilled'?result.value:[]));
    newsCache={at:Date.now(),data};
    return data;
  })().finally(()=>{newsInFlight=null;});
  return newsInFlight;
}
function summarizeNewsImpact(news: NewsItem[], events: ReturnType<typeof detectEvents>) { const breaking = events.filter(e => e.impact === 'BREAKING'); const high = events.filter(e => e.impact === 'HIGH'); const bullish = news.filter(n => n.sentiment === 'BULLISH' && (n.impact === 'HIGH' || n.impact === 'BREAKING')).length; const bearish = news.filter(n => n.sentiment === 'BEARISH' && (n.impact === 'HIGH' || n.impact === 'BREAKING')).length; const newest = [...news].sort((a, b) => a.freshnessMs - b.freshnessMs)[0]; return { level: breaking.length ? 'BREAKING' : high.length ? 'HIGH' : news.length ? 'MEDIUM' : 'NONE', breakingCount: breaking.length, highImpactCount: high.length, bullishHighImpact: bullish, bearishHighImpact: bearish, latestPublishedAt: newest?.publishedAt ?? null, latestAgeMs: newest?.freshnessMs ?? null, sourceCount: new Set(news.map(n => n.source)).size, headlines: breaking.slice(0, 5).map(e => ({ title: e.title, source: e.source, assets: e.assets, sentiment: e.sentiment, url: e.url, publishedAt: e.publishedAt })) }; }
function horizonMs(interval: string) { const m = interval.match(/^(\d+)(m|h|d|w|M)$/); if (!m) return 3_600_000; const n = Number(m[1]); const unit = m[2]; const ms = unit === 'm' ? 60_000 : unit === 'h' ? 3_600_000 : unit === 'd' ? 86_400_000 : unit === 'w' ? 604_800_000 : 30 * 86_400_000; return n * ms * 8; }

function buildMarketIntelligenceScore(technical:any,multi:any,risk:any,signal:any,scenarios:any,newsImpact:any,advanced:any){
  const clamp=(n:number)=>Math.max(0,Math.min(100,Math.round(n)));
  const trend=technical?.structure?.trend;
  const trendScore=trend==='UP'||trend==='DOWN'?80:trend==='SIDEWAYS'?50:25;
  const momentum=technical?.indicators?.rsi14;
  const momentumScore=momentum==null?50:(momentum>=55&&momentum<=72)||(momentum>=28&&momentum<=45)?75:55;
  const flow=advanced?.microstructure?.deltaNotional;
  const flowTotal=(advanced?.microstructure?.buyNotional||0)+(advanced?.microstructure?.sellNotional||0);
  const flowScore=flowTotal>0?clamp(50+(flow/flowTotal)*50):50;
  const liquidity=advanced?.microstructure?.orderBookImbalance;
  const liquidityScore=liquidity==null?50:clamp(50+liquidity*100);
  const mtf=multi?.score??50;
  const newsPenalty=newsImpact?.level==='BREAKING'?20:newsImpact?.level==='HIGH'?10:0;
  const riskPenalty=Math.min(35,Number(risk?.score)||0);
  const scenarioRows=Array.isArray(scenarios?.scenarios)?scenarios.scenarios:[];
  const dominantId=String(scenarios?.dominant||'').toLowerCase();
  const dominantScenario=scenarioRows.find((row:any)=>String(row?.id||'').toLowerCase()===dominantId) || [...scenarioRows].sort((a:any,b:any)=>Number(b?.probability||0)-Number(a?.probability||0))[0];
  const scenarioScore=Number.isFinite(Number(dominantScenario?.probability))?Number(dominantScenario.probability):50;
  const raw=trendScore*.18+momentumScore*.12+flowScore*.20+liquidityScore*.12+Number(mtf)*.18+Number(signal?.confidence||0)*.10+scenarioScore*.10-newsPenalty*.35-riskPenalty*.15;
  const score=clamp(raw);
  const regime=technical?.volatility?.regime==='HIGH'?'HIGH_VOLATILITY':trend==='UP'?'TREND_UP':trend==='DOWN'?'TREND_DOWN':trend==='SIDEWAYS'?'SIDEWAYS':'UNKNOWN';
  const manipulationRisk=clamp(Math.abs(Number(liquidity)||0)*100+((technical?.volatility?.regime==='HIGH')?35:0)+(Math.abs(Number(advanced?.derivatives?.basisPct)||0)>0.5?20:0));
  return {score,regime,manipulationRisk,components:{trend:trendScore,momentum:momentumScore,flow:flowScore,liquidity:liquidityScore,multiTimeframe:Number(mtf)||0,signal:Number(signal?.confidence)||0},method:'Weighted live-data intelligence score; not a profit probability.'};
}

const cycleInFlight=new Map<string,ReturnType<typeof runCycleInternal>>();
// Per-process protection: this limits pressure on one Node.js worker, not the whole Render service.
const analysisScheduler=createBoundedScheduler({maxConcurrent:3,maxQueued:12});
async function loadStrategyOpenInterestChange(symbol:string,interval:string,now=Date.now()):Promise<number|null>{
  const supportedPeriods=new Set(['5m','15m','30m','1h','2h','4h','6h','12h','1d']);
  if(!supportedPeriods.has(interval))return null;
  const periodMs:Record<string,number>={'5m':300_000,'15m':900_000,'30m':1_800_000,'1h':3_600_000,'2h':7_200_000,'4h':14_400_000,'6h':21_600_000,'12h':43_200_000,'1d':86_400_000};
  try{
    const archive=await loadStoredHistoricalFuturesOpenInterest({symbol,period:interval,startTime:now-30*86_400_000,endTime:now-1});
    if(!archive.configured||archive.points.length<2)return null;
    const latest=archive.points.at(-1)!;
    const previous=archive.points.at(-2)!;
    const duration=periodMs[interval];
    if(now-latest.timestamp>duration*2||latest.timestamp-previous.timestamp>duration*3)return null;
    if(previous.sumOpenInterest<=0)return null;
    const changePct=((latest.sumOpenInterest-previous.sumOpenInterest)/previous.sumOpenInterest)*100;
    return Number.isFinite(changePct)?changePct:null;
  }catch{return null;}
}
async function runCycleInternal(safeSymbol:string,safeInterval:string,chart:ChartContext,chartVision?:ChartVisionContext|null){
  await initializePersistentMemory();
  let [market, advanced, news, multiTimeFrame] = await Promise.all([getMarkets(), getAdvancedMarketData(safeSymbol, safeInterval, 200), loadNews(), analyzeMultiTimeframe(safeSymbol, safeInterval)]);
  let futuresDepthEvidence: Awaited<ReturnType<typeof loadStoredFuturesDepthBook>> | null = null;
  const depthAllowlist = (process.env.DRO_FUTURES_DEPTH_SYMBOLS || 'BTCUSDT,ETHUSDT')
    .split(',').map(value => value.trim().toUpperCase()).filter(Boolean);
  if (depthAllowlist.includes(safeSymbol.toUpperCase())) {
    try {
      futuresDepthEvidence = await loadStoredFuturesDepthBook({ symbol: safeSymbol });
      if (futuresDepthEvidence.healthy) {
        advanced = applySynchronizedFuturesDepth(advanced, futuresDepthEvidence);
      } else {
        advanced = {
          ...advanced,
          sourceHealth: { ...advanced.sourceHealth, 'Binance Futures Depth Stream': 'down' },
          warnings: [...advanced.warnings, 'Synchronized Binance Futures depth stream is missing, stale or recovering; unsynchronized depth is excluded from evidence.'],
        };
      }
    } catch {
      futuresDepthEvidence = null;
    }
  }
  // Futures is the primary execution venue. Never silently substitute Spot candles
  // or depth into Futures technicals; Spot remains a separately labelled reference feed.
  const candles = advanced.futures.candles;
  const futuresCandleFreshness = assessFuturesCandleFreshness(candles, safeInterval);
  const activeOrderBook = advanced.futures.orderBook;
  const technical = analyzeTechnical(candles, activeOrderBook.bids, activeOrderBook.asks);
  const chartPatterns = analyzeChartPatterns(candles);
  const signal = applyChartVision(buildSignal(advanced, technical), chartVision);
  const forecast = buildForecast(advanced, technical);
  const risk = assessRisk(advanced, technical, signal);
  const scenarios = buildScenarios(advanced, technical, signal, forecast);
  const asset = safeSymbol.replace(/USDT$/i, '').toUpperCase();
  const assetNews = news.filter(item => item.assets.includes(asset) || item.assets.length === 0);
  const events = detectEvents(assetNews);
  const newsImpact = summarizeNewsImpact(assetNews, events);
  const eventReaction = assessEventReaction(assetNews, risk);
  const marketRegime = detectMarketRegime(advanced, technical);
  const liquidityBrain = analyzeLiquidityBrain(advanced);
  const rawAnalysts = await runAnalystBrain(advanced, technical, assetNews, safeInterval, chartVision);
  let derivativesPressureSnapshot: Awaited<ReturnType<typeof buildDerivativesPressureSnapshot>> | null = null;
  let derivativesPressureReport: DerivativesPressureReport;
  let derivativesPressureGeneratedAt = Date.now();
  try {
    derivativesPressureSnapshot = await buildDerivativesPressureSnapshot({ symbol: safeSymbol, now: derivativesPressureGeneratedAt });
    derivativesPressureReport = derivativesPressureSnapshot.report;
    derivativesPressureGeneratedAt = derivativesPressureSnapshot.generatedAt;
  } catch {
    derivativesPressureReport = analyzeDerivativesPressure({
      symbol: safeSymbol, now: derivativesPressureGeneratedAt, openInterest: [], funding: [], liquidations: [],
      collector: { connected: false, lastHeartbeatAt: -1, lastEventAt: null, queueDepth: 20_000, receivedEvents: 0 },
    });
  }
  const evidencePacket = buildMarketEvidencePacket({data:advanced,technical,news:assetNews,scenarios,symbol:safeSymbol,timeframe:safeInterval,derivativesPressure:derivativesPressureSnapshot,futuresDepth:futuresDepthEvidence});
  const analystReadiness=applyAnalystEvidenceContracts(rawAnalysts,evidencePacket);
  const analysts=analystReadiness.opinions;
  const eligibleAnalysts=analystReadiness.eligible;
  const currentPrice = advanced.futures.price;
  const regime = marketRegime.regime;
  const latestFuturesCandle = advanced.futures.candles.at(-1);
  // Anchor each paper forecast to the next Futures candle boundary, never to a
  // partially elapsed candle. Outcome evaluation uses Futures history only.
  const forecastPathStartAt = latestFuturesCandle ? latestFuturesCandle.closeTime + 1 : undefined;
  rememberAnalystOpinions(safeSymbol, regime, eligibleAnalysts, currentPrice ?? undefined, safeInterval, forecastPathStartAt);
  const outcomeLearning = advanced.futures.candles.length
    ? evaluateMaturedPredictions(safeSymbol, safeInterval, advanced.futures.candles, regime)
    : { evaluated: 0, skipped: 0, incomplete: 0, method: 'closed-candle-fixed-horizon-v1', warning: 'Futures candle history unavailable; forecasts remain unevaluated.' };
  const legacyConsensus = synthesizeOpinions(eligibleAnalysts, safeSymbol, marketRegime.regime, safeInterval);
  const familyConsensus = synthesizeFamilyConsensus(eligibleAnalysts);
  const consensus = {...legacyConsensus,...familyConsensus,confidence:familyConsensus.confidence};
  const decisionAudit = buildDecisionAudit(analysts, scenarios);
  const activeStrategy = await getActiveStrategy();
  const strategyVersion = activeStrategy?.id ?? 'baseline-unversioned';
  const cycleId = `${safeSymbol}-${Date.now()}`;
  const qualityFactors = [
    {id:'market',ok:market.markets.length>0&&market.markets.every(row=>row.quality==='live'),penalty:12,reason:'market snapshot unavailable or stale'},
    {id:'futures-primary',ok:advanced.futures.price!==null&&advanced.futures.candles.length>=50&&advanced.sourceHealth['Binance Futures Price']==='healthy'&&advanced.sourceHealth['Binance Futures OHLCV']==='healthy'&&futuresCandleFreshness.fresh,penalty:20,reason:'Futures primary price or OHLCV feed is unavailable, stale or degraded'},
    {id:'futures-candle-freshness',ok:futuresCandleFreshness.fresh,penalty:25,reason:futuresCandleFreshness.reason||'Futures candle freshness could not be verified'}, 
    {id:'candles',ok:candles.length>=50,penalty:15,reason:'insufficient candle history'},
    {id:'technical',ok:technical.confidence>=70,penalty:12,reason:'technical confidence is weak'},
    {id:'news',ok:newsImpact.sourceCount>=2 || newsImpact.level==='NONE',penalty:5,reason:'limited news coverage'},
    {id:'timeframe',ok:!multiTimeFrame.conflict,penalty:8,reason:'timeframe conflict detected'},
    {id:'event',ok:eventReaction.level!=='CRITICAL',penalty:15,reason:'critical event reaction'},
    {id:'futures-depth',ok:futuresDepthEvidence?.healthy===true,penalty:5,reason:'live Futures depth stream is missing or stale'},
  ];
  const qualityPenalty=Math.min(55,qualityFactors.filter(x=>!x.ok).reduce((s,x)=>s+x.penalty,0));
  const confidenceBeforeGate=consensus.confidence;
  const gatedConfidence=Math.max(0,Math.round(confidenceBeforeGate*(1-qualityPenalty/100)));
  const confidenceGate={before:confidenceBeforeGate,after:gatedConfidence,penalty:qualityPenalty,factors:qualityFactors.filter(x=>!x.ok).map(x=>x.reason),status:qualityPenalty>=30?'DEGRADED':qualityPenalty>=15?'CAUTION':'HEALTHY'};
  const warnings = [...market.warnings, ...advanced.warnings, ...technical.warnings, ...chartPatterns.warnings, ...risk.reasons, ...eventReaction.reasons, ...multiTimeFrame.warnings];
  if(qualityPenalty>0) warnings.push(`Decision confidence quality gate applied: -${qualityPenalty}% due to data/context limitations.`);
  if (newsImpact.level === 'NONE') warnings.push('All configured news sources returned no validated stories for this cycle.'); else if (newsImpact.sourceCount < 2) warnings.push(`News coverage is currently limited to ${newsImpact.sourceCount} validated source(s).`);
  if (newsImpact.level === 'BREAKING') warnings.push(`Breaking news detected: ${newsImpact.breakingCount} high-priority event(s); revalidate directional risk before acting.`);
  if (eventReaction.level === 'CRITICAL') warnings.push('Event reaction is CRITICAL: new directional decisions should be treated as blocked until fresh confirmation.');
  if (newsImpact.latestAgeMs !== null && newsImpact.latestAgeMs > 6 * 60 * 60 * 1000) warnings.push('News feed is older than 6 hours; news-derived context may be stale.');
  if (chart.quality === 'partial') warnings.push('Browser chart context is partial: page price was observed but could not be fully verified.');
  if (chart.quality === 'verified' && chart.ageMs > 120000) warnings.push('Browser chart context is older than 2 minutes.');
  if (multiTimeFrame.conflict) warnings.push('Timeframe conflict detected: directional structure disagrees across sampled intervals.');
  const disagreementPenalty = Math.min(18, Math.max(0, Number(consensus.dissent?.length || 0) * 2));
  if (disagreementPenalty > 0) warnings.push(`Analyst disagreement penalty applied: -${disagreementPenalty}%.`);
  if (disagreementPenalty > 10) warnings.push('High analyst disagreement: DRO should prefer NO TRADE until independent evidence converges.');
  const riskAllowsEntry = riskAllowsDirectionalEntry(risk);
  if (!riskAllowsEntry) warnings.push(`Risk engine blocked directional entry: ${risk.level} / ${risk.positionRisk}.`);
  const invalidation = evaluateInvalidation(signal, technical, advanced, { confidenceGate: { ...confidenceGate, after: Math.max(0, confidenceGate.after - disagreementPenalty) }, eventReaction, multiTimeframe: multiTimeFrame, scenarios });
  if (invalidation.status === 'NO_TRADE') warnings.push(`Invalidation engine blocked directional execution: ${invalidation.reasons.join(' | ')}`);
  else if (invalidation.status === 'CAUTION') warnings.push(`Invalidation engine raised caution: ${invalidation.reasons.join(' | ')}`);
  const intelligenceScore=buildMarketIntelligenceScore(technical,multiTimeFrame,risk,signal,scenarios,newsImpact,advanced);
  const strategyLast=candles.at(-1), strategyPrevious=candles.at(-2);
  const strategyVolumeExpansion=strategyLast&&strategyPrevious&&strategyPrevious.volume>0
    ? strategyLast.volume/strategyPrevious.volume>1.2 : null;
  const strategyPriceOutsideBand=strategyLast&&technical.indicators.bollingerUpper!==null&&technical.indicators.bollingerLower!==null
    ? strategyLast.close>technical.indicators.bollingerUpper?'UPPER' as const:strategyLast.close<technical.indicators.bollingerLower?'LOWER' as const:'INSIDE' as const
    : 'UNKNOWN' as const;
  const dominantScenarioId=String(scenarios.dominant||'').toLowerCase();
  const strategyScenarioDirection=dominantScenarioId.includes('bull')?'LONG' as const:dominantScenarioId.includes('bear')?'SHORT' as const:'NEUTRAL' as const;
  const strategyOpenInterestChangePct=await loadStrategyOpenInterestChange(safeSymbol,safeInterval);
  const strategySelection=selectAdaptiveStrategy({symbol:safeSymbol,interval:safeInterval,history:getStrategyTrackRecords(safeSymbol,safeInterval,marketRegime.regime),context:{
    regime:marketRegime.regime,trend:technical.structure.trend==='UP'||technical.structure.trend==='DOWN'||technical.structure.trend==='SIDEWAYS'?technical.structure.trend:'UNKNOWN',
    rsi:technical.indicators.rsi14,volatilityHigh:technical.volatility.regime==='HIGH',volumeExpansion:strategyVolumeExpansion,
    priceOutsideBand:strategyPriceOutsideBand,
    orderBookAvailable:advanced.futures.orderBook.bids.length>0&&advanced.futures.orderBook.asks.length>0,
    orderBookImbalance:advanced.futures.orderBook.bids.length>0&&advanced.futures.orderBook.asks.length>0?advanced.microstructure.orderBookImbalance:null,
    tradesAvailable:Array.isArray(advanced.futures.trades)&&advanced.futures.trades.length>0,
    fundingAvailable:advanced.futures.fundingRate!==null,fundingRate:advanced.futures.fundingRate,
    openInterestChangeAvailable:strategyOpenInterestChangePct!==null,openInterestChangePct:strategyOpenInterestChangePct,
    liquidationFeedAvailable:advanced.sourceHealth['Binance Futures Liquidations']==='healthy',
    newsAvailable:newsImpact.sourceCount>0,breakingNews:newsImpact.level==='BREAKING',
    multiTimeframeConflict:multiTimeFrame.conflict,scenarioDirection:strategyScenarioDirection,riskScore:typeof risk.score==='number'&&Number.isFinite(risk.score)?risk.score:Number.NaN,
  }});
  if(strategySelection.status!=='SELECTED')warnings.push('Adaptive strategy router abstained: '+strategySelection.abstentionReasons.join(' | '));
  else warnings.push('Adaptive strategy selected '+strategySelection.selected!.name+' ('+strategySelection.selected!.direction+'), fit '+strategySelection.selected!.fitScore+'/100. This is a context-fit score, not a win probability.');
  if (liquidityBrain.bias !== 'NEUTRAL' && liquidityBrain.confidence >= 65) warnings.push(`Liquidity brain: ${liquidityBrain.bias} pressure (${liquidityBrain.confidence}% confidence, score ${liquidityBrain.score}).`);
  warnings.push(...liquidityBrain.warnings);
  const liquidityConflict = (liquidityBrain.confidence >= 70 && liquidityBrain.bias !== 'NEUTRAL' && ((liquidityBrain.bias === 'BUY' && signal.signal === 'SHORT') || (liquidityBrain.bias === 'SELL' && signal.signal === 'LONG')));
  if (liquidityConflict) warnings.push(`Liquidity/order-flow conflict blocked directional execution: ${liquidityBrain.bias} liquidity pressure opposes ${signal.signal}.`);
  const proposedAction = signal.signal === 'LONG' || signal.signal === 'SHORT' ? signal.signal : 'NO_TRADE';
  if (derivativesPressureSnapshot) warnings.push(...derivativesPressureSnapshot.warnings.map(message => 'Derivatives pressure: ' + message));
  else warnings.push('Derivatives pressure service failed; directional decisions are vetoed until persisted evidence is available.');
  const cognitiveDecision = evaluateCognitiveDecision({
    packet:evidencePacket,
    opinions:eligibleAnalysts,
    proposedAction,
    requiredEvidence:['futures.ohlcv','futures.trades'],
    scenarios:{scenarios:scenarios.scenarios.map(row=>({id:row.id,probability:row.probability})),dominant:scenarios.dominant},
    derivativesPressure:{report:derivativesPressureReport,generatedAt:derivativesPressureGeneratedAt},
  });
  if(cognitiveDecision.governanceStatus==='VETOED')warnings.push('DRO COGNITIVE CORE veto: '+cognitiveDecision.abstentionReasons.join(' | '));
  if(analystReadiness.noDataCount>0)warnings.push(analystReadiness.noDataCount+' analyst(s) abstained with NO_DATA because their required evidence is not available or verified.');
  const cognitiveApproved=cognitiveDecision.approvedAction===proposedAction&&proposedAction!=='NO_TRADE';
  const strategyApproved=strategySelection.status==='SELECTED'&&strategySelection.selected?.direction===proposedAction;
  if(proposedAction!=='NO_TRADE'&&!strategyApproved)warnings.push('Adaptive strategy router did not select a strategy aligned with the proposed direction; directional signal is blocked.');
  const finalSignal = invalidation.finalSignal === signal.signal && riskAllowsEntry && !liquidityConflict && cognitiveApproved && strategyApproved && futuresCandleFreshness.fresh ? signal : {
    ...signal,
    signal: 'NO TRADE' as const,
    confidence: Math.min(signal.confidence, gatedConfidence),
    entry: advanced.futures.price,
    stopLoss: null,
    takeProfits: [],
    riskReward: null,
    invalidation: invalidation.reasons[0] ?? signal.invalidation,
  };
  const tradeSide = finalSignal.signal === 'LONG' || finalSignal.signal === 'SHORT' ? finalSignal.signal : 'NO TRADE';
  const entryAllowed = invalidation.canEnter && riskAllowsEntry && !liquidityConflict && cognitiveApproved && strategyApproved && futuresCandleFreshness.fresh && tradeSide !== 'NO TRADE' && Number.isFinite(Number(finalSignal.entry));
  const horizonMinutes = Math.max(5, Math.round(horizonMs(safeInterval) / 60000));
  const entryAt = entryAllowed ? new Date().toISOString() : null;
  const exitAt = entryAllowed ? new Date(Date.now() + horizonMinutes * 60000).toISOString() : null;
  const primaryTarget = finalSignal.takeProfits?.[0] ?? null;
  const tradePlan = {
    status: entryAllowed ? 'SIGNAL' : 'NO TRADE', side: entryAllowed ? tradeSide : 'NO TRADE', symbol: safeSymbol, interval: safeInterval,
    entry: entryAllowed ? finalSignal.entry : null, stopLoss: entryAllowed ? finalSignal.stopLoss : null, takeProfit: entryAllowed ? primaryTarget : null,
    takeProfits: entryAllowed ? finalSignal.takeProfits : [], riskReward: entryAllowed ? finalSignal.riskReward : null, entryAt, exitAt,
    horizonMinutes: entryAllowed ? horizonMinutes : null, confidence: entryAllowed ? Math.min(gatedConfidence, finalSignal.confidence) : gatedConfidence,
    invalidation: invalidation.reasons[0] ?? finalSignal.invalidation,
    analysis: entryAllowed
      ? 'پس از اسکن عمیق ' + safeSymbol + ' در تایم‌فریم ' + safeInterval + '، موتور تصمیم با ترکیب ساختار قیمت، مومنتوم، جریان معاملات، عمق دفتر سفارش، مشتقات، سناریوها، چندتایم‌فریم و ریسک به ' + tradeSide + ' رسیده است. ورود فقط در قیمت/شرایط فعلی و تا زمانی معتبر است که حد ضرر و شروط ابطال نقض نشده باشند. این خروجی یک برآورد مدل‌محور است و تضمین سود نیست.'
      : 'اسکن عمیق ' + safeSymbol + ' کامل شد اما همگرایی داده‌ها یا گیت ایمنی برای ورود کافی نیست. موتور فعلاً NO TRADE می‌دهد و منتظر تأیید تازه یا رفع شرط ابطال می‌ماند.',
  };
  const decisionTrace = buildDecisionTrace({ signal: finalSignal, consensus, analysts, confidenceGate, invalidation });
  if (chartVision?.direction && chartVision.direction !== 'UNKNOWN') warnings.push(`Chart vision integrated: ${chartVision.direction} (${Math.round(Number(chartVision.confidence)||0)}% confidence).`);
  const startPrice = advanced.futures.price;
  const forecastAt = new Date().toISOString();
  if(startPrice!==null&&Number.isFinite(startPrice)&&startPrice>0&&forecast.bias!=='UNAVAILABLE'){
    const forecastBucket=Math.floor(Date.now()/60000);
    const snapshotId=`${safeSymbol}:${safeInterval}:${forecastBucket}`;
    void recordForecastSnapshot({id:snapshotId,symbol:safeSymbol,interval:safeInterval,forecastAt,bias:forecast.bias,confidence:forecast.confidence,startPrice,expectedLow:forecast.expectedLow,expectedHigh:forecast.expectedHigh,horizonMs:horizonMs(safeInterval),cycleId}).catch(()=>undefined);
  }
  return {cycleId,strategyVersion,generatedAt:forecastAt,symbol:safeSymbol,interval:safeInterval,chartContext:chart,marketRegime,liquidityBrain,intelligenceScore,strategySelection,tradePlan,chartPatterns,multiTimeframe:multiTimeFrame,risk,eventReaction,market,marketData:advanced,technical,signal:finalSignal,forecast,scenarios,analysts,consensus:{...consensus,confidence:gatedConfidence},cognitiveCore:{version:'dro-cognitive-core-v1',evidencePacket,decision:cognitiveDecision,derivativesPressure:{report:derivativesPressureReport,generatedAt:derivativesPressureGeneratedAt},analystsReady:eligibleAnalysts.length,analystsNoData:analystReadiness.noDataCount},confidenceGate,decisionAudit,invalidation,decisionTrace,news:assetNews.slice(0,30),events:events.slice(0,10),newsImpact,dataValid:market.markets.length>0&&market.markets.every(row=>row.quality==='live')&&advanced.futures.price!==null&&advanced.futures.candles.length>=50&&advanced.sourceHealth['Binance Futures Price']==='healthy'&&advanced.sourceHealth['Binance Futures OHLCV']==='healthy'&&futuresCandleFreshness.fresh&&candles.length>=20&&technical.confidence>=50,sourceHealth:{...market.sourceHealth,...advanced.sourceHealth},warnings, outcomeLearning, memoryLearning: { enabled: true, analystPredictionsRecorded: eligibleAnalysts.length, automaticEvaluation: true }};
}

export async function runIntelligenceCycle(symbol='BTCUSDT',interval='15m',chartInput?:Partial<ChartContext>|null,chartVision?:ChartVisionContext|null){
  const safeSymbol=String(symbol).toUpperCase().replace(/[^A-Z0-9]/g,'')||'BTCUSDT';
  const safeInterval=normalizeInterval(interval);
  const chart=normalizeChartContext(chartInput,safeSymbol,safeInterval) ?? { source:'browser', symbol:safeSymbol, interval:safeInterval, pagePrice:null, observedAt:new Date().toISOString(), extraction:'none', quality:'none', ageMs:0 };
  const visionKey=chartVision?createHash('sha256').update(JSON.stringify({direction:chartVision.direction,confidence:chartVision.confidence,visualQuality:chartVision.visualQuality,symbol:chartVision.symbol,timeframe:chartVision.timeframe,lastVisiblePrice:chartVision.lastVisiblePrice,trend:chartVision.trend,marketStructure:chartVision.marketStructure,liquidity:chartVision.liquidity,volumeContext:chartVision.volumeContext,indicatorContext:chartVision.indicatorContext,invalidation:chartVision.invalidation,patterns:chartVision.patterns?.slice(0,20),support:chartVision.support?.slice(0,20),resistance:chartVision.resistance?.slice(0,20),evidence:chartVision.evidence?.slice(0,30),uncertainty:chartVision.uncertainty?.slice(0,20)})).digest('hex'):'none';
  const chartKey=buildChartContextCacheKey(chart);
  const key=`${safeSymbol}:${safeInterval}:${visionKey}:${chartKey}`;
  const cached=cycleCache.get(key);
  if(cached&&Date.now()-cached.at<CYCLE_CACHE_TTL_MS){return {...cached.result,cycleId:`${safeSymbol}-cached-${cached.at}`,generatedAt:new Date(cached.result.generatedAt).toISOString(),chartContext:chart};}
  const pending=cycleInFlight.get(key);
  if(pending){const result=await pending;return {...result,cycleId:`${safeSymbol}-shared-${Date.now()}`,generatedAt:new Date().toISOString(),chartContext:chart};}
  const promise=analysisScheduler.run(()=>runCycleInternal(safeSymbol,safeInterval,chart,chartVision)).then(result=>{cycleCache.set(key,{at:Date.now(),result});if(cycleCache.size>24){const oldest=[...cycleCache.entries()].sort((a,b)=>a[1].at-b[1].at)[0];if(oldest)cycleCache.delete(oldest[0]);}return result;}).finally(()=>cycleInFlight.delete(key));
  cycleInFlight.set(key,promise);
  return promise;
}
