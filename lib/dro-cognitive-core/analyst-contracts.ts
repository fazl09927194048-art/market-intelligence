import { ANALYSTS } from '../analysts';

export type AnalystEvidenceKey =
  | 'futures.price' | 'futures.ohlcv' | 'futures.volume' | 'futures.orderbook'
  | 'futures.trades' | 'futures.funding' | 'futures.open_interest_history'
  | 'futures.liquidations' | 'futures.basis' | 'spot.price' | 'spot.ohlcv'
  | 'news.verified' | 'macro.events' | 'cross_asset.correlation'
  | 'market.breadth' | 'btc.dominance' | 'eth.ecosystem_flows'
  | 'onchain.flows' | 'market.volatility' | 'market.structure'
  | 'market.levels' | 'forecast.scenarios' | 'decision.evidence';

export type AnalystRoleType = 'SPECIALIST' | 'GOVERNANCE';
export type AnalystContract = {
  analystId: string;
  version: string;
  roleType: AnalystRoleType;
  requiredEvidence: AnalystEvidenceKey[];
  optionalEvidence: AnalystEvidenceKey[];
  maxAgeMs: Partial<Record<AnalystEvidenceKey, number>>;
  maxAbsoluteScore: 100;
  supportsNoData: true;
  outputRequirements: readonly ['status', 'score', 'confidence', 'evidenceIds', 'conflicts', 'invalidation'];
};

const seconds = (n:number) => n * 1_000;
const minutes = (n:number) => n * 60_000;
const hours = (n:number) => n * 3_600_000;

const definitions: Record<string, Omit<AnalystContract,'analystId'|'version'|'maxAbsoluteScore'|'supportsNoData'|'outputRequirements'>> = {
 trend:{roleType:'SPECIALIST',requiredEvidence:['futures.ohlcv'],optionalEvidence:['market.structure','market.volatility'],maxAgeMs:{'futures.ohlcv':minutes(3)}},
 momentum:{roleType:'SPECIALIST',requiredEvidence:['futures.ohlcv'],optionalEvidence:['futures.trades'],maxAgeMs:{'futures.ohlcv':minutes(3),'futures.trades':seconds(30)}},
 volatility:{roleType:'SPECIALIST',requiredEvidence:['futures.ohlcv'],optionalEvidence:['market.volatility'],maxAgeMs:{'futures.ohlcv':minutes(5)}},
 volume:{roleType:'SPECIALIST',requiredEvidence:['futures.volume','futures.ohlcv'],optionalEvidence:['futures.trades'],maxAgeMs:{'futures.volume':minutes(2),'futures.ohlcv':minutes(3)}},
 liquidity:{roleType:'SPECIALIST',requiredEvidence:['futures.orderbook'],optionalEvidence:['futures.trades'],maxAgeMs:{'futures.orderbook':seconds(10),'futures.trades':seconds(30)}},
 futures:{roleType:'SPECIALIST',requiredEvidence:['futures.funding'],optionalEvidence:['futures.open_interest_history','futures.liquidations','futures.basis'],maxAgeMs:{'futures.funding':minutes(10),'futures.open_interest_history':minutes(10),'futures.liquidations':seconds(15),'futures.basis':minutes(2)}},
 structure:{roleType:'SPECIALIST',requiredEvidence:['futures.ohlcv'],optionalEvidence:['market.structure','market.levels'],maxAgeMs:{'futures.ohlcv':minutes(5)}},
 breakout:{roleType:'SPECIALIST',requiredEvidence:['futures.ohlcv','futures.volume'],optionalEvidence:['futures.orderbook'],maxAgeMs:{'futures.ohlcv':minutes(3),'futures.volume':minutes(3),'futures.orderbook':seconds(15)}},
 'mean-reversion':{roleType:'SPECIALIST',requiredEvidence:['futures.ohlcv'],optionalEvidence:['market.volatility','market.levels'],maxAgeMs:{'futures.ohlcv':minutes(3)}},
 scalp:{roleType:'SPECIALIST',requiredEvidence:['futures.price','futures.orderbook','futures.trades'],optionalEvidence:['futures.ohlcv'],maxAgeMs:{'futures.price':seconds(5),'futures.orderbook':seconds(5),'futures.trades':seconds(10)}},
 swing:{roleType:'SPECIALIST',requiredEvidence:['futures.ohlcv'],optionalEvidence:['market.structure','market.volatility'],maxAgeMs:{'futures.ohlcv':minutes(15)}},
 risk:{roleType:'SPECIALIST',requiredEvidence:['futures.price','futures.ohlcv'],optionalEvidence:['futures.orderbook','market.volatility'],maxAgeMs:{'futures.price':seconds(10),'futures.ohlcv':minutes(3)}},
 sentiment:{roleType:'SPECIALIST',requiredEvidence:['news.verified'],optionalEvidence:['futures.funding','market.breadth'],maxAgeMs:{'news.verified':hours(2)}},
 news:{roleType:'SPECIALIST',requiredEvidence:['news.verified'],optionalEvidence:['macro.events'],maxAgeMs:{'news.verified':hours(2),'macro.events':hours(12)}},
 event:{roleType:'SPECIALIST',requiredEvidence:['macro.events'],optionalEvidence:['news.verified','cross_asset.correlation'],maxAgeMs:{'macro.events':hours(12)}},
 macro:{roleType:'SPECIALIST',requiredEvidence:['macro.events'],optionalEvidence:['cross_asset.correlation','btc.dominance'],maxAgeMs:{'macro.events':hours(24)}},
 correlation:{roleType:'SPECIALIST',requiredEvidence:['cross_asset.correlation'],optionalEvidence:['btc.dominance','market.breadth'],maxAgeMs:{'cross_asset.correlation':minutes(15)}},
 btc:{roleType:'SPECIALIST',requiredEvidence:['futures.ohlcv'],optionalEvidence:['btc.dominance','futures.orderbook'],maxAgeMs:{'futures.ohlcv':minutes(3),'btc.dominance':minutes(15)}},
 eth:{roleType:'SPECIALIST',requiredEvidence:['futures.ohlcv'],optionalEvidence:['eth.ecosystem_flows','futures.orderbook'],maxAgeMs:{'futures.ohlcv':minutes(3),'eth.ecosystem_flows':hours(1)}},
 altcoin:{roleType:'SPECIALIST',requiredEvidence:['market.breadth'],optionalEvidence:['cross_asset.correlation','btc.dominance'],maxAgeMs:{'market.breadth':minutes(10)}},
 onchain:{roleType:'SPECIALIST',requiredEvidence:['onchain.flows'],optionalEvidence:['futures.price','futures.open_interest_history'],maxAgeMs:{'onchain.flows':hours(1)}},
 funding:{roleType:'SPECIALIST',requiredEvidence:['futures.funding'],optionalEvidence:['futures.open_interest_history','futures.basis'],maxAgeMs:{'futures.funding':minutes(10),'futures.open_interest_history':minutes(10)}},
 oi:{roleType:'SPECIALIST',requiredEvidence:['futures.open_interest_history'],optionalEvidence:['futures.price','futures.funding'],maxAgeMs:{'futures.open_interest_history':minutes(10)}},
 liquidation:{roleType:'SPECIALIST',requiredEvidence:['futures.liquidations'],optionalEvidence:['futures.price','futures.open_interest_history'],maxAgeMs:{'futures.liquidations':seconds(15)}},
 orderflow:{roleType:'SPECIALIST',requiredEvidence:['futures.trades'],optionalEvidence:['futures.orderbook'],maxAgeMs:{'futures.trades':seconds(15),'futures.orderbook':seconds(10)}},
 pattern:{roleType:'SPECIALIST',requiredEvidence:['futures.ohlcv'],optionalEvidence:['market.structure'],maxAgeMs:{'futures.ohlcv':minutes(3)}},
 fibonacci:{roleType:'SPECIALIST',requiredEvidence:['futures.ohlcv'],optionalEvidence:['market.levels'],maxAgeMs:{'futures.ohlcv':minutes(15)}},
 support:{roleType:'SPECIALIST',requiredEvidence:['futures.ohlcv'],optionalEvidence:['market.levels','futures.volume'],maxAgeMs:{'futures.ohlcv':minutes(5)}},
 resistance:{roleType:'SPECIALIST',requiredEvidence:['futures.ohlcv'],optionalEvidence:['market.levels','futures.volume'],maxAgeMs:{'futures.ohlcv':minutes(5)}},
 forecast:{roleType:'SPECIALIST',requiredEvidence:['futures.ohlcv','forecast.scenarios'],optionalEvidence:['market.volatility','market.structure'],maxAgeMs:{'futures.ohlcv':minutes(5)}},
 critic:{roleType:'GOVERNANCE',requiredEvidence:['decision.evidence'],optionalEvidence:['forecast.scenarios','news.verified','macro.events'],maxAgeMs:{'decision.evidence':seconds(30)}},
 verifier:{roleType:'GOVERNANCE',requiredEvidence:['decision.evidence'],optionalEvidence:[],maxAgeMs:{'decision.evidence':seconds(30)}},
 consensus:{roleType:'GOVERNANCE',requiredEvidence:['decision.evidence'],optionalEvidence:[],maxAgeMs:{'decision.evidence':seconds(30)}},
};

export const ANALYST_CONTRACTS: readonly AnalystContract[] = Object.freeze(ANALYSTS.map(analyst => {
 const definition=definitions[analyst.id];
 if(!definition)throw new Error('Missing Cognitive Core contract for analyst: '+analyst.id);
 return Object.freeze({
  analystId:analyst.id,version:'1.0.0',...definition,maxAbsoluteScore:100 as const,supportsNoData:true as const,
  outputRequirements:['status','score','confidence','evidenceIds','conflicts','invalidation'] as const,
 });
}));

export function getAnalystContract(analystId:string):AnalystContract|null {
 return ANALYST_CONTRACTS.find(contract=>contract.analystId===analystId)??null;
}

export function validateAnalystContractCoverage():{ok:boolean;missing:string[];unexpected:string[]} {
 const expected=new Set(ANALYSTS.map(analyst=>analyst.id));
 const actual=new Set(ANALYST_CONTRACTS.map(contract=>contract.analystId));
 return {ok:expected.size===actual.size&&[...expected].every(id=>actual.has(id)),missing:[...expected].filter(id=>!actual.has(id)),unexpected:[...actual].filter(id=>!expected.has(id))};
}
