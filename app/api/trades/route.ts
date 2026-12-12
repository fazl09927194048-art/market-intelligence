import {NextResponse} from 'next/server';
export const dynamic='force-dynamic';
type RawTrade={a?:number;p?:string;q?:string;T?:number;m?:boolean};
async function load(url:string,signal:AbortSignal){
 const r=await fetch(url,{signal,cache:'no-store',headers:{accept:'application/json'}});
 if(!r.ok)throw new Error('Binance '+r.status);
 const rows=await r.json();
 if(!Array.isArray(rows))throw new Error('Invalid Binance trade response');
 return rows as RawTrade[];
}
export async function GET(req:Request){
 const u=new URL(req.url);
 const raw=(u.searchParams.get('symbol')||'BTCUSDT').toUpperCase();
 const symbol=/^[A-Z0-9]{2,20}$/.test(raw)?raw:'BTCUSDT';
 const parsed=Number(u.searchParams.get('limit')||100);
 const limit=Math.min(1000,Math.max(20,Number.isFinite(parsed)?Math.floor(parsed):100));
 const started=Date.now();
 const controller=new AbortController();
 const timer=setTimeout(()=>controller.abort(),3500);
 try{
  let rows:RawTrade[]=[];
  let source='Binance USD-M Futures aggTrades';
  let fallbackWarning:string|null=null;
  try{
   rows=await load(`https://fapi.binance.com/fapi/v1/aggTrades?symbol=${encodeURIComponent(symbol)}&limit=${limit}`,controller.signal);
  }catch(futuresError){
   source='Binance Spot aggTrades (Futures fallback)';
   fallbackWarning='Futures aggregate-trade feed unavailable; Spot trades are shown as fallback.';
   rows=await load(`https://data-api.binance.vision/api/v3/aggTrades?symbol=${encodeURIComponent(symbol)}&limit=${limit}`,controller.signal);
  }
  const trades=rows.map(x=>{const price=Number(x.p),qty=Number(x.q);return{price,qty,value:price*qty,time:Number(x.T),id:Number(x.a),side:x.m?'SELL':'BUY'};})
   .filter(x=>Number.isFinite(x.price)&&x.price>0&&Number.isFinite(x.qty)&&x.qty>0&&Number.isFinite(x.time));
  const buy=trades.filter(x=>x.side==='BUY'),sell=trades.filter(x=>x.side==='SELL');
  const buyVolume=buy.reduce((a,x)=>a+x.value,0),sellVolume=sell.reduce((a,x)=>a+x.value,0);
  const totalVolume=buyVolume+sellVolume;
  return NextResponse.json({symbol,marketType:source.startsWith('Binance USD-M Futures')?'FUTURES':'SPOT',trades,buyCount:buy.length,sellCount:sell.length,buyVolume,sellVolume,totalVolume,buyPct:totalVolume?buyVolume/totalVolume*100:null,sellPct:totalVolume?sellVolume/totalVolume*100:null,source,warning:fallbackWarning,fetchedAt:new Date().toISOString(),latencyMs:Date.now()-started},{headers:{'Cache-Control':'no-store'}});
 }catch(e){
  return NextResponse.json({error:e instanceof Error?e.message:'Trade feed unavailable',symbol,source:'Binance USD-M Futures with Spot fallback',dataValid:false,latencyMs:Date.now()-started},{status:502,headers:{'Cache-Control':'no-store'}});
 }finally{clearTimeout(timer)}
}
