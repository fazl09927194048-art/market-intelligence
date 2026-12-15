import {NextRequest,NextResponse} from 'next/server';
import {getSessionUserId} from '@/lib/exchange/session';
import {deleteExchange,getExchange,audit} from '@/lib/exchange/db';
import {exchangeManager} from '@/lib/exchange/manager';
import {evaluateTestnetPreflight} from '@/lib/exchange/testnet-preflight';
import {consumeRateLimit} from '@/lib/request-guard';

export const dynamic='force-dynamic';

function noStore(body:unknown,status=200){
 return NextResponse.json(body,{status,headers:{'Cache-Control':'no-store','Pragma':'no-cache'}});
}
function sameOrigin(req:NextRequest){
 const origin=req.headers.get('origin');
 if(!origin)return true;
 try{return new URL(origin).host.toLowerCase()===req.nextUrl.host.toLowerCase();}
 catch{return false;}
}
function safeExchangeError(error:unknown,credentials?:{apiKey?:string;apiSecret?:string}){
 let message=typeof error==='string'?error:error instanceof Error?error.message:'Exchange request failed safely.';
 for(const secret of [credentials?.apiKey,credentials?.apiSecret])if(secret)message=message.split(secret).join('[REDACTED]');
 return message.replace(/(api[-_ ]?key|api[-_ ]?secret|signature|authorization)(\\s*[:=]\\s*)[^\\s,;]+/gi,'$1$2[REDACTED]').slice(0,500);
}
async function boundedProbe<T>(name:string,fn:()=>Promise<T>,summarize:(value:T)=>Record<string,unknown>,timeoutMs=15000){
 const started=Date.now();
 let timer:ReturnType<typeof setTimeout>|undefined;
 try{
  const value=await Promise.race([fn(),new Promise<never>((_,reject)=>{timer=setTimeout(()=>reject(new Error('Probe timed out; result is not considered healthy.')),timeoutMs)})]);
  return {name,status:'OK',latencyMs:Date.now()-started,...summarize(value)};
 }catch(error){return {name,status:'FAILED',latencyMs:Date.now()-started,message:safeExchangeError(error)}}
 finally{if(timer)clearTimeout(timer);}
}

export async function DELETE(req:NextRequest,{params}:{params:Promise<{id:string}>}){
 if(!sameOrigin(req))return noStore({ok:false,error:'Cross-origin exchange changes are blocked.'},403);
 const rate=consumeRateLimit(req,'exchange-delete',5);
 if(!rate.allowed)return noStore({ok:false,error:'RATE_LIMITED',retryAfter:rate.retryAfter},429);
 const id=(await params).id;
 try{
  const userId=await getSessionUserId();
  await deleteExchange(userId,id);
  await audit({userId,action:'DELETE_EXCHANGE',status:'SUCCESS'});
  return noStore({ok:true});
 }catch(e){return noStore({ok:false,error:e instanceof Error?e.message:'Delete failed'},400);}
}

export async function GET(req:NextRequest,{params}:{params:Promise<{id:string}>}){
 const rate=consumeRateLimit(req,'exchange-account-read',30);
 if(!rate.allowed)return noStore({ok:false,error:'RATE_LIMITED',retryAfter:rate.retryAfter},429);
 const id=(await params).id;
 const q=req.nextUrl.searchParams;
 try{
  const userId=await getSessionUserId();
  const x=await getExchange(userId,id);
  const op=q.get('op')||'account';
  const m:any=exchangeManager;
  if(op==='diagnostics'){
   const checkedAt=new Date().toISOString();
   const started=Date.now();
   const connection=await m.test(x.record.name,x.credentials);
   if(!connection.ok)return noStore({ok:false,exchange:x.record.name,checkedAt,totalLatencyMs:Date.now()-started,connection:{status:'FAILED',message:safeExchangeError(connection.message,x.credentials)},capabilities:connection.permissions||null,probes:[],overallStatus:'DEGRADED'},502);
   const probes=await Promise.all([
    boundedProbe('positions',()=>m.positions(x.record.name,x.credentials),(v:any)=>({positionCount:Array.isArray(v?.positions)?v.positions.length:Array.isArray(v)?v.length:null})),
    boundedProbe('regular_open_orders',()=>m.openOrders(x.record.name,x.credentials),(v:any)=>({orderCount:Array.isArray(v)?v.length:null})),
    boundedProbe('native_protection_orders',()=>m.protectionOrders(x.record.name,x.credentials),(v:any)=>({orderCount:Array.isArray(v?.orders)?v.orders.length:null,complete:v?.complete===true,blockers:Array.isArray(v?.blockers)?v.blockers.map((item:any)=>String(item).slice(0,240)):[]})),
   ]);
   const failed=probes.filter((p:any)=>p.status!=='OK').length;
   const incomplete=probes.some((p:any)=>p.name==='native_protection_orders'&&p.complete!==true);
   const overallStatus=failed>0?'DEGRADED':incomplete?'PARTIAL':'HEALTHY';
   return noStore({ok:failed===0,exchange:x.record.name,environment:x.record.environment,accountType:x.record.account_type,checkedAt,totalLatencyMs:Date.now()-started,connection:{status:'VERIFIED',permissions:connection.permissions},capabilityBoundary:{marketData:connection.permissions?.marketData===true,accountRead:connection.permissions?.accountRead===true,trading:connection.permissions?.trading===true,withdrawals:false,executionEnabled:false},probes,overallStatus,lastSync:x.record.last_sync||null},failed>0?207:200);
  }
  if(op==='preflight'){
   const symbols=(q.get('symbols')||'BTCUSDT,ETHUSDT').split(',').map(s=>s.trim().toUpperCase());
   let connection:any={ok:false,permissions:null};
   let markets:unknown=null;
   if(String(x.record.environment).toUpperCase()==='TESTNET'&&String(x.record.account_type).toUpperCase()==='FUTURES'){
    connection=await m.test(x.record.name,x.credentials);
    if(connection.ok)markets=await m.markets(x.record.name,x.credentials);
   }
   const preflight=evaluateTestnetPreflight({credentials:{environment:x.record.environment,accountType:x.record.account_type},connected:connection.ok===true,permissions:connection.permissions||null,markets,symbols});
   return noStore({ok:true,preflight,liveOrdersCreated:false},preflight.ready?200:409);
  }
  if(op==='balance')return noStore({ok:true,balance:await m.balance(x.record.name,x.credentials)});
  if(op==='markets')return noStore({ok:true,markets:await m.markets(x.record.name,x.credentials)});
  if(op==='ticker')return noStore({ok:true,ticker:await m.ticker(x.record.name,x.credentials,(q.get('symbol')||'BTCUSDT').toUpperCase())});
  if(op==='orderbook')return noStore({ok:true,orderBook:await m.orderBook(x.record.name,x.credentials,(q.get('symbol')||'BTCUSDT').toUpperCase(),100)});
  if(op==='orders')return noStore({ok:true,orders:await m.openOrders(x.record.name,x.credentials,q.get('symbol')||undefined)});
  if(op==='positions')return noStore({ok:true,positions:await m.positions(x.record.name,x.credentials)});
  if(op!=='account')return noStore({ok:false,error:'Unsupported exchange operation.'},400);
  return noStore({ok:true,account:await m.account(x.record.name,x.credentials)});
 }catch(e){return noStore({ok:false,error:safeExchangeError(e)},502);}
}
