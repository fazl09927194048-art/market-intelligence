import {NextRequest,NextResponse} from 'next/server';
import {getSessionUserId} from '@/lib/exchange/session';
import {getExchange,listExchanges} from '@/lib/exchange/db';
import {exchangeManager} from '@/lib/exchange/manager';
import {consumeRateLimit} from '@/lib/request-guard';
export const dynamic='force-dynamic';
export async function GET(req:NextRequest){
 const rate=consumeRateLimit(req,'trading-monitor',10);
 if(!rate.allowed)return NextResponse.json({ok:false,error:'RATE_LIMITED'},{status:429,headers:{'Cache-Control':'no-store','Retry-After':String(rate.retryAfter)}});
 try{
  const userId=await getSessionUserId();
  let exchangeId=req.nextUrl.searchParams.get('exchangeId')||'';
  const symbol=(req.nextUrl.searchParams.get('symbol')||'BTCUSDT').trim().toUpperCase();
  if(!/^[A-Z0-9]{2,20}$/.test(symbol)||exchangeId.length>128)return NextResponse.json({ok:false,error:'Invalid symbol or exchangeId.'},{status:400,headers:{'Cache-Control':'no-store'}});
  if(!exchangeId){const xs=await listExchanges(userId);if(xs.length!==1)return NextResponse.json({ok:false,error:'Select exchangeId when multiple exchanges are connected.'},{status:409});exchangeId=String(xs[0].id)}
  const x=await getExchange(userId,exchangeId);
  
  if(String(x.record.account_type||'SPOT').toUpperCase()!=='FUTURES')return NextResponse.json({ok:false,error:'Reliable position monitoring currently requires a USD-M Futures account. Spot fill-history estimates are intentionally disabled.'},{status:501,headers:{'Cache-Control':'no-store'}});
  const result=await exchangeManager.positions(x.record.name,x.credentials);
  const rows=(Array.isArray(result?.positions)?result.positions:[]).filter((p:any)=>String(p?.symbol||'').toUpperCase()===symbol&&Math.abs(Number(p?.positionAmt)||0)>0);
  if(!rows.length)return NextResponse.json({ok:true,hasPosition:false,symbol,positions:[],checkedAt:new Date().toISOString()},{headers:{'Cache-Control':'no-store'}});
  const positions=rows.map((p:any)=>{
   const amount=Number(p.positionAmt),entry=Number(p.entryPrice),mark=Number(p.markPrice),pnl=Number(p.unRealizedProfit);
   const side=String(p.positionSide||'BOTH').toUpperCase()==='LONG'?'LONG':String(p.positionSide||'BOTH').toUpperCase()==='SHORT'?'SHORT':amount>0?'LONG':'SHORT';
   const priceMovePct=Number.isFinite(entry)&&entry>0&&Number.isFinite(mark)&&mark>0?((mark-entry)/entry)*(side==='LONG'?1:-1)*100:null;
   const alert=Number.isFinite(pnl)&&pnl>0?'PROFIT':Number.isFinite(pnl)&&pnl<0?'LOSS':'NORMAL';
   return {symbol,side,positionSide:p.positionSide||'BOTH',quantity:Math.abs(amount),quantityUnit:'BASE_ASSET',contractQuantity:Number.isFinite(Number(p.contractQuantity))?Number(p.contractQuantity):null,contractMultiplier:Number.isFinite(Number(p.contractMultiplier))?Number(p.contractMultiplier):null,entryPrice:Number.isFinite(entry)?entry:null,markPrice:Number.isFinite(mark)?mark:null,unrealizedPnl:Number.isFinite(pnl)?pnl:null,priceMovePct,alert};
  });
  return NextResponse.json({ok:true,hasPosition:true,symbol,positions,checkedAt:new Date().toISOString(),source:String(x.record.name).toUpperCase()+'_USDM_POSITION_RISK'},{headers:{'Cache-Control':'no-store'}});
 }catch(e){return NextResponse.json({ok:false,error:e instanceof Error?e.message:'Monitor failed'},{status:502,headers:{'Cache-Control':'no-store'}})}
}
