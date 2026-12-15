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
  if(!rows.length)return NextResponse.json({ok:true,hasPosition:false,symbol,positions:[],protection:{state:'NO_POSITION',orders:[],complete:true,blockers:[]},checkedAt:new Date().toISOString()},{headers:{'Cache-Control':'no-store'}});
  const protectionSnapshot=String(x.record.name).toLowerCase()==='toobit'
   ? await exchangeManager.protectionOrders(x.record.name,x.credentials,symbol)
   : {orders:[],complete:false,blockers:['Native protection status is not exposed by this adapter.']};
  const positions=rows.map((p:any)=>{
   const amount=Number(p.positionAmt),entry=Number(p.entryPrice),mark=Number(p.markPrice),pnl=Number(p.unRealizedProfit);
   const side=String(p.positionSide||'BOTH').toUpperCase()==='LONG'?'LONG':String(p.positionSide||'BOTH').toUpperCase()==='SHORT'?'SHORT':amount>0?'LONG':'SHORT';
   const priceMovePct=Number.isFinite(entry)&&entry>0&&Number.isFinite(mark)&&mark>0?((mark-entry)/entry)*(side==='LONG'?1:-1)*100:null;
   const alert=Number.isFinite(pnl)&&pnl>0?'PROFIT':Number.isFinite(pnl)&&pnl<0?'LOSS':'NORMAL';
   const contractQuantity=Number.isFinite(Number(p.contractQuantity))?Number(p.contractQuantity):null;
   const matching=(Array.isArray(protectionSnapshot.orders)?protectionSnapshot.orders:[]).filter((o:any)=>
    String(o.symbol||'').toUpperCase()===symbol &&
    String(o.positionSide||'').toUpperCase()===side &&
    String(o.status||'').toUpperCase()==='ORDER_NEW');
   const fixedStops=matching.filter((o:any)=>String(o.stopCategory||'')==='STOP_PROFIT_LOSS'&&String(o.stopOrderType||'').toUpperCase()==='STOP_LOSS'&&Number(o.stopPrice)>0);
   const fixedTargets=matching.filter((o:any)=>String(o.stopCategory||'')==='STOP_PROFIT_LOSS'&&String(o.stopOrderType||'').toUpperCase()==='TAKE_PROFIT'&&Number(o.stopPrice)>0);
   const availableContracts=p.available===undefined||p.available===null?null:(Number.isFinite(Number(p.available))?Number(p.available):null);
   const fullPositionStop=fixedStops.find((o:any)=>Number(o.origQty)===0);
   const fullStop=fullPositionStop && contractQuantity!==null && availableContracts!==null && availableContracts>=contractQuantity
    ? fullPositionStop : null;
   const partialStop=fixedStops.length>0&&!fullStop;
   const coverageUnknown=Boolean(fullPositionStop)&&(contractQuantity===null||availableContracts===null);
   const protectionState=!protectionSnapshot.complete||coverageUnknown?'UNKNOWN':fullStop?'PROTECTED':partialStop?'PARTIALLY_PROTECTED':'UNPROTECTED';
   return {symbol,side,positionSide:p.positionSide||'BOTH',quantity:Math.abs(amount),quantityUnit:'BASE_ASSET',contractQuantity,contractMultiplier:Number.isFinite(Number(p.contractMultiplier))?Number(p.contractMultiplier):null,entryPrice:Number.isFinite(entry)?entry:null,markPrice:Number.isFinite(mark)?mark:null,unrealizedPnl:Number.isFinite(pnl)?pnl:null,priceMovePct,alert,
    protection:{state:protectionState,availableContractQuantity:availableContracts,positionContractQuantity:contractQuantity,stopLossOrders:fixedStops.map((o:any)=>({orderId:o.orderId,clientOrderId:o.clientOrderId,stopPrice:o.stopPrice,contractQuantity:o.origQty,fullPosition:Number(o.origQty)===0,verifiedFullPosition:fullStop?.orderId===o.orderId,status:o.status})),takeProfitOrders:fixedTargets.map((o:any)=>({orderId:o.orderId,stopPrice:o.stopPrice,contractQuantity:o.origQty,status:o.status})),conditionalPlanOrders:matching.filter((o:any)=>String(o.stopCategory||'')==='STOP').map((o:any)=>({orderId:o.orderId,type:o.type,stopPrice:o.stopPrice,contractQuantity:o.origQty,status:o.status})),blockers:protectionSnapshot.blockers||[]}};
  });
  });
  return NextResponse.json({ok:true,hasPosition:true,symbol,positions,protection:{complete:protectionSnapshot.complete,blockers:protectionSnapshot.blockers||[],source:protectionSnapshot.source},checkedAt:new Date().toISOString(),source:String(x.record.name).toUpperCase()+'_USDM_POSITION_RISK'},{headers:{'Cache-Control':'no-store'}});
 }catch(e){return NextResponse.json({ok:false,error:e instanceof Error?e.message:'Monitor failed'},{status:502,headers:{'Cache-Control':'no-store'}})}
}
