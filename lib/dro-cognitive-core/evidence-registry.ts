export type EvidenceStatus = 'VALID' | 'DEGRADED' | 'MISSING' | 'STALE' | 'INVALID' | 'DUPLICATE';
export type EvidenceSourceStatus = 'healthy' | 'degraded' | 'down';
export type EvidencePacketStatus = 'READY' | 'DEGRADED' | 'BLOCKED';
export type EvidenceInput<T = unknown> = { key:string; source:string; providerId:string; symbol:string; timeframe?:string; observedAt:string|number|null; receivedAt:string|number; value:T; unit?:string; sourceStatus:EvidenceSourceStatus; provenance?:string[] };
export type EvidenceRecord<T = unknown> = { id:string; key:string; source:string; providerId:string; symbol:string; timeframe:string|null; observedAt:string|null; receivedAt:string|null; ageMs:number|null; processingDelayMs:number|null; value:T|null; unit:string|null; status:EvidenceStatus; confidence:number; reasons:string[]; provenance:string[] };
export type EvidencePolicy = { requiredKeys?:string[]; maxAgeMsByKey?:Record<string,number>; numericBoundsByKey?:Record<string,{min?:number;max?:number}>; maxFutureSkewMs?:number; nowMs?:number };
export type EvidencePacket = { version:'dro-evidence-v1'; createdAt:string; symbol:string; timeframe:string|null; status:EvidencePacketStatus; quality:number; coverage:{supplied:number;valid:number;degraded:number;missing:number;stale:number;invalid:number;duplicate:number}; requiredMissing:string[]; records:EvidenceRecord[]; warnings:string[] };
const DEFAULT_MAX_AGE_MS=120_000, DEFAULT_FUTURE_SKEW_MS=5_000;
function parseTimestamp(value:string|number|null|undefined):number|null { if(typeof value==='number')return Number.isFinite(value)?value:null; if(typeof value!=='string'||!value.trim())return null; const parsed=Date.parse(value); return Number.isFinite(parsed)?parsed:null; }
function isUsableValue(value:unknown,depth=0):boolean { if(depth>8||value===null||value===undefined)return false; if(typeof value==='number')return Number.isFinite(value); if(typeof value==='string')return value.trim().length>0; if(typeof value==='boolean')return true; if(Array.isArray(value))return value.length>0&&value.every(item=>isUsableValue(item,depth+1)); if(typeof value==='object'){const entries=Object.entries(value as Record<string,unknown>);return entries.length>0&&entries.every(([key,item])=>key.trim().length>0&&isUsableValue(item,depth+1));} return false; }
function stableValue(value:unknown):string { if(value===null||typeof value!=='object')return String(value); if(Array.isArray(value))return '['+value.map(stableValue).join(',')+']'; return '{'+Object.entries(value as Record<string,unknown>).sort(([a],[b])=>a.localeCompare(b)).map(([k,v])=>k+':'+stableValue(v)).join(',')+'}'; }
function hash(value:string):string { let h=2166136261; for(let i=0;i<value.length;i++)h=Math.imul(h^value.charCodeAt(i),16777619); return (h>>>0).toString(36); }
function recordId(input:EvidenceInput):string { return 'ev_'+hash([input.key,input.providerId,input.source,input.symbol.toUpperCase(),input.timeframe??'',input.unit??'',String(input.observedAt??''),stableValue(input.value)].join('|')); }
function numericOutOfBounds(value:unknown,bounds?:{min?:number;max?:number}):boolean { return !!bounds&&typeof value==='number'&&((bounds.min!==undefined&&value<bounds.min)||(bounds.max!==undefined&&value>bounds.max)); }
export function buildEvidencePacket(inputs:EvidenceInput[],symbol:string,timeframe:string|null=null,policy:EvidencePolicy={}):EvidencePacket {
 const now=policy.nowMs??Date.now(), required=[...new Set((policy.requiredKeys??[]).map(key=>key.trim()).filter(Boolean))], records:EvidenceRecord[]=[], seen=new Set<string>(), warnings:string[]=[];
 for(const input of inputs){
  const key=String(input.key??'').trim(), source=String(input.source??'').trim(), inputSymbol=String(input.symbol??'').trim().toUpperCase(), providerId=String(input.providerId??'').trim().toLowerCase(), observedMs=parseTimestamp(input.observedAt), parsedReceivedMs=parseTimestamp(input.receivedAt), receivedMs=parsedReceivedMs??now, ageMs=observedMs===null?null:Math.max(0,now-observedMs), reasons:string[]=[];
  let status:EvidenceStatus='VALID', confidence=100;
  if(!key||!source||!inputSymbol||!providerId){status='INVALID';confidence=0;reasons.push('Evidence key, source, symbol and explicit provider identity are required.');}
  else if(inputSymbol!==symbol.trim().toUpperCase()){status='INVALID';confidence=0;reasons.push('Evidence symbol does not match the decision symbol.');}
  else if(parsedReceivedMs===null){status='INVALID';confidence=0;reasons.push('A valid local receipt timestamp is required.');}
  else if(parsedReceivedMs>now+(policy.maxFutureSkewMs??DEFAULT_FUTURE_SKEW_MS)){status='INVALID';confidence=0;reasons.push('Local receipt timestamp is implausibly in the future.');}
  else if(!['healthy','degraded','down'].includes(String(input.sourceStatus))){status='INVALID';confidence=0;reasons.push('Source-health state must be healthy, degraded or down.');}
  else if(!isUsableValue(input.value)){status='MISSING';confidence=0;reasons.push('Evidence value is null, empty, non-finite or structurally unusable.');}
  else if(observedMs===null){status='INVALID';confidence=0;reasons.push('A valid source observation timestamp is required.');}
  else if(observedMs>now+(policy.maxFutureSkewMs??DEFAULT_FUTURE_SKEW_MS)||observedMs>receivedMs+(policy.maxFutureSkewMs??DEFAULT_FUTURE_SKEW_MS)){status='INVALID';confidence=0;reasons.push('Source observation timestamp is implausibly in the future.');}
  else if(ageMs!==null&&ageMs>(policy.maxAgeMsByKey?.[key]??DEFAULT_MAX_AGE_MS)){status='STALE';confidence=0;reasons.push('Evidence exceeded its freshness budget.');}
  else if(numericOutOfBounds(input.value,policy.numericBoundsByKey?.[key])){status='INVALID';confidence=0;reasons.push('Numeric evidence is outside configured safety bounds.');}
  else if(!input.sourceStatus){status='INVALID';confidence=0;reasons.push('Explicit source-health status is required.');}
  else if(input.sourceStatus==='down'){status='MISSING';confidence=0;reasons.push('Source is reported down.');}
  else if(input.sourceStatus==='degraded'){status='DEGRADED';confidence=55;reasons.push('Source is degraded and must be down-weighted.');}
  const id=recordId(input), duplicateKey=[key,providerId,source,inputSymbol,String(input.timeframe??''),String(input.unit??''),String(observedMs??''),stableValue(input.value)].join('|');
  if(seen.has(duplicateKey)){status='DUPLICATE';confidence=0;reasons.push('Duplicate evidence must not be counted twice.');}else seen.add(duplicateKey);
  records.push({id,key,source,providerId:providerId||'unknown',symbol:inputSymbol,timeframe:input.timeframe??null,observedAt:observedMs===null?null:new Date(observedMs).toISOString(),receivedAt:parsedReceivedMs===null?null:new Date(parsedReceivedMs).toISOString(),ageMs,processingDelayMs:parsedReceivedMs===null?null:Math.max(0,now-parsedReceivedMs),value:['MISSING','STALE','INVALID','DUPLICATE'].includes(status)?null:input.value,unit:input.unit??null,status,confidence,reasons,provenance:Array.isArray(input.provenance)?input.provenance.filter(x=>typeof x==='string').slice(0,20):[]});
 }
 for(const key of required)if(!records.some(r=>r.key===key&&r.status==='VALID'))warnings.push('Required evidence unavailable or not fully valid: '+key);
 const coverage={supplied:records.length,valid:records.filter(x=>x.status==='VALID').length,degraded:records.filter(x=>x.status==='DEGRADED').length,missing:records.filter(x=>x.status==='MISSING').length,stale:records.filter(x=>x.status==='STALE').length,invalid:records.filter(x=>x.status==='INVALID').length,duplicate:records.filter(x=>x.status==='DUPLICATE').length};
 const requiredMissing=required.filter(key=>!records.some(r=>r.key===key&&r.status==='VALID')), quality=records.length?Math.round(records.reduce((sum,r)=>sum+r.confidence,0)/records.length):0;
 const hasRequiredFailure=requiredMissing.length>0, hasAnyFailure=records.some(r=>['MISSING','STALE','INVALID','DUPLICATE'].includes(r.status));
 if(records.length===0)warnings.push('No evidence records were supplied; a decision cannot be supported.');
 const status:EvidencePacketStatus=hasRequiredFailure||records.length===0?'BLOCKED':hasAnyFailure||coverage.degraded>0?'DEGRADED':'READY';
 return {version:'dro-evidence-v1',createdAt:new Date(now).toISOString(),symbol:symbol.trim().toUpperCase(),timeframe,status,quality,coverage,requiredMissing,records,warnings};
}
export function getUsableEvidence<T=unknown>(packet:EvidencePacket,key:string):EvidenceRecord<T>[] { return packet.records.filter(r=>r.key===key&&(r.status==='VALID'||r.status==='DEGRADED')) as EvidenceRecord<T>[]; }
export function getEvidenceValue<T=unknown>(packet:EvidencePacket,key:string):T|null { const record=packet.records.find(r=>r.key===key&&r.status==='VALID'); return record?record.value as T:null; }
export function assertEvidenceReady(packet:EvidencePacket,requiredKeys:string[]=[]):{ok:boolean;reasons:string[]} { const reasons=[...packet.warnings]; for(const key of requiredKeys)if(!packet.records.some(r=>r.key===key&&r.status==='VALID'))reasons.push('No valid evidence for required key: '+key); return {ok:packet.status!=='BLOCKED'&&reasons.length===0,reasons:[...new Set(reasons)]}; }
