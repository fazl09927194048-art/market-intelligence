import {NextRequest,NextResponse} from 'next/server';import {getSessionUserId} from '@/lib/exchange/session';import {deleteExchange,getExchange,audit} from '@/lib/exchange/db';import {exchangeManager} from '@/lib/exchange/manager';import {consumeRateLimit} from '@/lib/request-guard';
export const dynamic='force-dynamic';
export async function DELETE(_req:NextRequest,{params}:{params:Promise<{id:string}>}){const id=(await params).id;try{const userId=await getSessionUserId();await deleteExchange(userId,id);await audit({userId,action:'DELETE_EXCHANGE',status:'SUCCESS'});return NextResponse.json({ok:true})}catch(e){return NextResponse.json({ok:false,error:e instanceof Error?e.message:'Delete failed'},{status:400})}}
export async function GET(req:NextRequest,{params}:{params:Promise<{id:string}>}){const guard=consumeRateLimit(req,'exchange-read',30);if(!guard.allowed)return NextResponse.json({ok:false,error:'Too many exchange requests. Please retry shortly.',retryAfterMs:guard.retryAfter*1000},{status:429,headers:{'Cache-Control':'no-store','Retry-After':String(guard.retryAfter)}});const id=(await params).id;const q=req.nextUrl.searchParams;try{const userId=await getSessionUserId();const x=await getExchange(userId,id);const op=q.get('op')||'account';const m:any=exchangeManager;
if(op==='analytics'){
 if(x.record.name!=='toobit')return NextResponse.json({ok:false,error:'Derivatives analytics bundle is currently implemented for Toobit.'},{status:501});
 const symbol=(q.get('symbol')||'BTCUSDT').toUpperCase();
 const interval=q.get('interval')||'15m';
 const period=q.get('period')||'15m';
 const tasks=[
  ['ticker',()=>m.ticker(x.record.name,x.credentials,symbol)],
  ['orderBook',()=>m.orderBook(x.record.name,x.credentials,symbol,100)],
  ['klines',()=>m.klines(x.record.name,x.credentials,symbol,interval,500)],
  ['markPrice',()=>m.markPrice(x.record.name,x.credentials,symbol)],
  ['fundingRate',()=>m.fundingRate(x.record.name,x.credentials,symbol)],
  ['openInterest',()=>m.openInterest(x.record.name,x.credentials,symbol)],
  ['longShortRatio',()=>m.longShortRatio(x.record.name,x.credentials,symbol,period,30)],
  ['recentTrades',()=>m.recentTrades(x.record.name,x.credentials,symbol,60)]
 ] as const;
 const settled=await Promise.allSettled(tasks.map(([,run])=>run()));
 const data:Record<string,unknown>={};
 const errors:Record<string,string>={};
 settled.forEach((result,index)=>{const key=tasks[index][0];if(result.status==='fulfilled')data[key]=result.value;else errors[key]=result.reason instanceof Error?result.reason.message:'Request failed'});
 return NextResponse.json({ok:Object.keys(errors).length===0,partial:Object.keys(errors).length>0,exchange:'toobit',symbol,interval,period,data,errors,retrievedAt:new Date().toISOString()},{headers:{'Cache-Control':'no-store'}});
}
if(op==='klines')return NextResponse.json({ok:true,klines:await m.klines(x.record.name,x.credentials,q.get('symbol')||'BTCUSDT',q.get('interval')||'15m',Number(q.get('limit')||500))});
if(op==='markPrice')return NextResponse.json({ok:true,markPrice:await m.markPrice(x.record.name,x.credentials,q.get('symbol')||'BTCUSDT')});
if(op==='fundingRate')return NextResponse.json({ok:true,fundingRate:await m.fundingRate(x.record.name,x.credentials,q.get('symbol')||'BTCUSDT')});
if(op==='openInterest')return NextResponse.json({ok:true,openInterest:await m.openInterest(x.record.name,x.credentials,q.get('symbol')||'BTCUSDT')});
if(op==='longShortRatio')return NextResponse.json({ok:true,longShortRatio:await m.longShortRatio(x.record.name,x.credentials,q.get('symbol')||'BTCUSDT',q.get('period')||'15m',Number(q.get('limit')||30))});
if(op==='trades')return NextResponse.json({ok:true,trades:await m.recentTrades(x.record.name,x.credentials,q.get('symbol')||'BTCUSDT',Number(q.get('limit')||60))});if(op==='balance')return NextResponse.json({ok:true,balance:await m.balance(x.record.name,x.credentials)});if(op==='markets')return NextResponse.json({ok:true,markets:await m.markets(x.record.name,x.credentials)});if(op==='ticker')return NextResponse.json({ok:true,ticker:await m.ticker(x.record.name,x.credentials,(q.get('symbol')||'BTCUSDT').toUpperCase())});if(op==='orderbook')return NextResponse.json({ok:true,orderBook:await m.orderBook(x.record.name,x.credentials,(q.get('symbol')||'BTCUSDT').toUpperCase(),100)});if(op==='orders')return NextResponse.json({ok:true,orders:await m.openOrders(x.record.name,x.credentials,q.get('symbol')||undefined)});if(op==='positions')return NextResponse.json({ok:true,positions:await m.positions(x.record.name,x.credentials)});return NextResponse.json({ok:true,account:await m.account(x.record.name,x.credentials)})}catch(e){return NextResponse.json({ok:false,error:e instanceof Error?e.message:'Exchange request failed'},{status:502})}}