export type ExchangeFillFee={commission?:unknown;makerRebate?:unknown;commissionAsset?:unknown;price?:unknown;orderId?:unknown};
export type FeeConversionResult={quoteAsset:string;quoteFees:number;complete:boolean;unresolvedAssets:string[]};
const QUOTES=['USDT','USDC','FDUSD','BUSD','BTC','ETH','BNB'];
export function splitTradingSymbol(symbol:string){const s=String(symbol||'').toUpperCase();const quote=QUOTES.find(q=>s.endsWith(q)&&s.length>q.length);if(!quote)return null;return{baseAsset:s.slice(0,-quote.length),quoteAsset:quote};}
export function convertFillsToQuoteFees(fills:ExchangeFillFee[],symbol:string,thirdAssetPrices:Record<string,number>={}):FeeConversionResult{
 const pair=splitTradingSymbol(symbol);if(!pair)return{quoteAsset:'',quoteFees:0,complete:false,unresolvedAssets:['UNKNOWN_QUOTE_ASSET']};
 let quoteFees=0;const unresolved=new Set<string>();
 for(const fill of fills){
  const commission=Number(fill.commission??0);
  const makerRebate=Number(fill.makerRebate??0);
  if(!Number.isFinite(commission)||commission<0||!Number.isFinite(makerRebate)||makerRebate<0){
   unresolved.add(String(fill.commissionAsset||'UNKNOWN'));continue;
  }
  // Toobit reports commission and makerRebate in the same commissionAsset.
  // Account for the net cost; rebates may legitimately make it negative.
  const netFee=commission-makerRebate;
  if(netFee===0)continue;
  const asset=String(fill.commissionAsset||'').toUpperCase();const price=Number(fill.price);
  if(!asset){unresolved.add('UNKNOWN');continue;}
  if(asset===pair.quoteAsset){quoteFees+=netFee;continue;}
  if(asset===pair.baseAsset&&Number.isFinite(price)&&price>0){quoteFees+=netFee*price;continue;}
  const conversion=Number(thirdAssetPrices[asset]);
  if(Number.isFinite(conversion)&&conversion>0){quoteFees+=netFee*conversion;continue;}
  unresolved.add(asset);
 }
 return{quoteAsset:pair.quoteAsset,quoteFees,complete:unresolved.size===0,unresolvedAssets:[...unresolved]};
}

export function calculateEntryFeeAllocation(totalFees:number,alreadyAllocated:number,closingQuantity:number,filledEntryQuantity:number){
 const total=Number.isFinite(totalFees)?totalFees:0;
 const allocated=Number.isFinite(alreadyAllocated)?alreadyAllocated:0;
 const closing=Number.isFinite(closingQuantity)?Math.max(0,closingQuantity):0;
 const filled=Number.isFinite(filledEntryQuantity)?Math.max(0,filledEntryQuantity):0;
 if(total===0||closing<=0||filled<=0)return 0;
 const tranche=total*Math.min(closing,filled)/filled;
 const remaining=total-allocated;
 return total>0?Math.min(Math.max(0,remaining),tranche):Math.max(Math.min(0,remaining),tranche);
}
export function calculateUnallocatedEntryFees(totalFees:number,alreadyAllocated:number,entryFeesComplete:boolean){
 if(!entryFeesComplete)return 0;
 const total=Number.isFinite(totalFees)?totalFees:0;
 const allocated=Number.isFinite(alreadyAllocated)?alreadyAllocated:0;
 return total-allocated;
}


export function calculateIncrementalFeeDelta(currentFeeTotal:number,previousFeeTotal:number,complete:boolean){
 if(!complete)return 0;
 const current=Number.isFinite(currentFeeTotal)?currentFeeTotal:0;
 const previous=Number.isFinite(previousFeeTotal)?previousFeeTotal:0;
 // A negative delta is valid when a newly reported maker rebate reduces net fees.
 return current-previous;
}

export function calculateTargetEntryFeeAllocation(totalFees:number,closedQuantity:number,filledEntryQuantity:number){
 const total=Number.isFinite(totalFees)?totalFees:0;
 const closed=Number.isFinite(closedQuantity)?Math.max(0,closedQuantity):0;
 const filled=Number.isFinite(filledEntryQuantity)?Math.max(0,filledEntryQuantity):0;
 if(total===0||closed<=0||filled<=0)return 0;
 return total*Math.min(closed,filled)/filled;
}


export function hasMaterialFeeAdjustment(delta:number,epsilon=1e-12){
 return Number.isFinite(delta)&&Math.abs(delta)>Math.max(0,Number.isFinite(epsilon)?epsilon:1e-12);
}
