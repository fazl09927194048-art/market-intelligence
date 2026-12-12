export type ExchangeFillFee={commission?:unknown;commissionAsset?:unknown;price?:unknown;orderId?:unknown};
export type FeeConversionResult={quoteAsset:string;quoteFees:number;complete:boolean;unresolvedAssets:string[]};
const QUOTES=['USDT','USDC','FDUSD','BUSD','BTC','ETH','BNB'];
export function splitTradingSymbol(symbol:string){const s=String(symbol||'').toUpperCase();const quote=QUOTES.find(q=>s.endsWith(q)&&s.length>q.length);if(!quote)return null;return{baseAsset:s.slice(0,-quote.length),quoteAsset:quote};}
export function convertFillsToQuoteFees(fills:ExchangeFillFee[],symbol:string,thirdAssetPrices:Record<string,number>={}):FeeConversionResult{
 const pair=splitTradingSymbol(symbol);if(!pair)return{quoteAsset:'',quoteFees:0,complete:false,unresolvedAssets:['UNKNOWN_QUOTE_ASSET']};
 let quoteFees=0;const unresolved=new Set<string>();
 for(const fill of fills){
  const fee=Number(fill.commission||0);if(!Number.isFinite(fee)||fee<0){unresolved.add(String(fill.commissionAsset||'UNKNOWN'));continue;}if(fee===0)continue;
  const asset=String(fill.commissionAsset||'').toUpperCase();const price=Number(fill.price);
  if(!asset){unresolved.add('UNKNOWN');continue;}
  if(asset===pair.quoteAsset){quoteFees+=fee;continue;}
  if(asset===pair.baseAsset&&Number.isFinite(price)&&price>0){quoteFees+=fee*price;continue;}
  const conversion=Number(thirdAssetPrices[asset]);
  if(Number.isFinite(conversion)&&conversion>0){quoteFees+=fee*conversion;continue;}
  unresolved.add(asset);
 }
 return{quoteAsset:pair.quoteAsset,quoteFees,complete:unresolved.size===0,unresolvedAssets:[...unresolved]};
}
