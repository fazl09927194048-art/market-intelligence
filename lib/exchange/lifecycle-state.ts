const STATE_RANK:Record<string,number>={CREATED:0,VALIDATING:1,APPROVED:2,SUBMITTING:3,ACKNOWLEDGED:4,PARTIALLY_FILLED:5,FILLED:6,PROTECTION_PENDING:7,PROTECTED:8,MONITORING:9,ADJUSTING:10,CLOSING:11,CLOSED:12,REJECTED:99,CANCELLED:99,CANCELED:99,EXPIRED:99,FAILED:99,UNKNOWN:98,RECONCILIATION_REQUIRED:97,EMERGENCY_CLOSED:99};

export function normalizeRemoteStatus(v:unknown,fallback:string){
 const s=String(v||fallback).toUpperCase();
 if(s==='CANCELLED')return 'CANCELLED';
 if(s==='CANCELED')return 'CANCELED';
 if(s==='PARTIALLY_FILLED')return 'PARTIALLY_FILLED';
 if(s==='NEW'||s==='PENDING_NEW'||s==='ACKNOWLEDGED')return 'ACKNOWLEDGED';
 if(s==='FILLED')return 'FILLED';
 if(s==='REJECTED')return 'REJECTED';
 if(s==='EXPIRED'||s==='EXPIRED_IN_MATCH')return s;
 return s||fallback;
}

export function lifecycleState(orderStatus:string,tradeState:string,executed:number,requested:number,isCloseOrder=false){
 const s=normalizeRemoteStatus(orderStatus,tradeState);
 if(!isCloseOrder&&tradeState==='CLOSED')return 'CLOSED';
 if(isCloseOrder){
  if(s==='FILLED')return 'CLOSED';
  if(['REJECTED','CANCELED','CANCELLED','EXPIRED','EXPIRED_IN_MATCH'].includes(s))return s;
  if(s==='PARTIALLY_FILLED'||(requested>0&&executed>0&&executed<requested))return 'PARTIALLY_FILLED';
  return tradeState==='CLOSING'||tradeState==='PARTIALLY_FILLED'?'CLOSING':s==='ACKNOWLEDGED'?'CLOSING':tradeState||'UNKNOWN';
 }
 if(s==='FILLED'){if(['CLOSING','PROTECTION_PENDING','PROTECTED','MONITORING','ADJUSTING'].includes(tradeState))return tradeState;return 'FILLED';}
 if(s==='PARTIALLY_FILLED'||(requested>0&&executed>0&&executed<requested))return 'PARTIALLY_FILLED';
 if(['REJECTED','CANCELED','CANCELLED','EXPIRED','EXPIRED_IN_MATCH'].includes(s)){
  if(executed>0){if(['CLOSING','PROTECTION_PENDING','PROTECTED','MONITORING','ADJUSTING'].includes(tradeState))return tradeState;return 'PARTIALLY_FILLED';}
  return s;
 }
 if(tradeState==='CLOSING')return 'CLOSING';
 if(['PROTECTED','MONITORING','ADJUSTING'].includes(tradeState))return tradeState;
 return s==='ACKNOWLEDGED'?'ACKNOWLEDGED':tradeState||'UNKNOWN';
}

export function validTransition(previous:string,next:string){
 if(previous===next)return true;
 if(STATE_RANK[previous]===undefined||STATE_RANK[next]===undefined)return false;
 if(next==='RECONCILIATION_REQUIRED'||next==='UNKNOWN')return true;
 if(next==='PARTIALLY_FILLED'&&['CANCELED','CANCELLED','EXPIRED'].includes(previous))return true;
 if(STATE_RANK[previous]>=90)return false;
 if(next==='PARTIALLY_FILLED'&&previous==='FILLED')return false;
 if(next==='PARTIALLY_FILLED'&&previous==='CLOSING')return true;
 if(next==='CLOSED'&&(previous==='CLOSING'||previous==='PARTIALLY_FILLED'))return true;
 return STATE_RANK[next]>=STATE_RANK[previous]||next==='CLOSING';
}

export function remainingPositionQuantity(isCloseOrder:boolean,requested:number,executed:number,previouslyClosed=0){
 const safeRequested=Number.isFinite(requested)?Math.max(0,requested):0;
 const safeExecuted=Number.isFinite(executed)?Math.max(0,executed):0;
 const safeClosed=Number.isFinite(previouslyClosed)?Math.max(0,previouslyClosed):0;
 return isCloseOrder?Math.max(0,safeRequested-safeExecuted):Math.max(0,safeExecuted-safeClosed);
}


export function protectionStateAfterPartialClose(cancellationConfirmed:boolean):'PROTECTION_PENDING'|'RECONCILIATION_REQUIRED' {
 return cancellationConfirmed?'PROTECTION_PENDING':'RECONCILIATION_REQUIRED';
}

export function isActiveProtectionStatus(status:unknown):boolean {
 return ['NEW','PENDING_NEW','ACKNOWLEDGED'].includes(String(status||'').toUpperCase());
}
