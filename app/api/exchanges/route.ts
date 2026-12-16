import {NextRequest,NextResponse} from 'next/server';
import {getSessionUserId} from '@/lib/exchange/session';
import {listExchanges,saveExchange,audit} from '@/lib/exchange/db';
import {exchangeManager} from '@/lib/exchange/manager';
import type {ExchangeCredentials} from '@/lib/exchange/types';
import {parseExchangeEnvironment} from '@/lib/exchange/environment';
import {consumeRateLimit,readBoundedJsonBody} from '@/lib/request-guard';
import {isSameOriginRequest} from '@/lib/origin-guard';

export const dynamic='force-dynamic';

function safeConnectionError(error:unknown,credentials?:{apiKey?:string;apiSecret?:string}){
 let message=typeof error==='string'?error:error instanceof Error?error.message:'Exchange connection failed safely.';
 for(const secret of [credentials?.apiKey,credentials?.apiSecret])if(secret)message=message.split(secret).join('[REDACTED]');
 return message.replace(/(api[-_ ]?key|api[-_ ]?secret|signature|authorization)(\\s*[:=]\\s*)[^\\s,;]+/gi,'$1$2[REDACTED]').slice(0,300);
}

export async function GET(){
 try{return NextResponse.json({ok:true,exchanges:await listExchanges(await getSessionUserId())},{headers:{'Cache-Control':'no-store'}})}
 catch(e){return NextResponse.json({ok:false,error:e instanceof Error?e.message:'Exchange storage unavailable'},{status:503,headers:{'Cache-Control':'no-store'}})}
}

export async function POST(req:NextRequest){
 if(!isSameOriginRequest(req))return NextResponse.json({ok:false,error:'CROSS_ORIGIN_BLOCKED'},{status:403,headers:{'Cache-Control':'no-store'}});
 const rate=consumeRateLimit(req,'exchange-connect',5);
 if(!rate.allowed)return NextResponse.json({ok:false,error:'Too many exchange connection attempts. Please retry shortly.'},{status:429,headers:{'Retry-After':String(rate.retryAfter),'Cache-Control':'no-store'}});
 const parsed=await readBoundedJsonBody<Record<string,unknown>>(req,32_768);
 if(!parsed.ok)return NextResponse.json({ok:false,error:parsed.error},{status:parsed.status,headers:{'Cache-Control':'no-store'}});
 const b=parsed.value;
 let credentials:ExchangeCredentials|undefined;
 try{
  const environment=parseExchangeEnvironment(b.environment);
  if(!environment)return NextResponse.json({ok:false,error:'Select TESTNET or LIVE explicitly. Missing or unknown environment is never defaulted to LIVE.'},{status:400});
  credentials={
   apiKey:typeof b.apiKey==='string'?b.apiKey.trim():'',
   apiSecret:typeof b.apiSecret==='string'?b.apiSecret.trim():'',
   passphrase:typeof b.passphrase==='string'?b.passphrase:undefined,
   environment,
   accountType:b.accountType==='FUTURES'?'FUTURES':'SPOT'
  };
  if(!credentials.apiKey||!credentials.apiSecret)return NextResponse.json({ok:false,error:'API Key and API Secret are required.'},{status:400});
  if(credentials.apiKey.length>512||credentials.apiSecret.length>1024||(credentials.passphrase?.length||0)>512)return NextResponse.json({ok:false,error:'Exchange credentials exceed the allowed length.'},{status:400});
  const name=typeof b.exchange==='string'?b.exchange.toLowerCase():'binance';
  if(!['binance','toobit'].includes(name))return NextResponse.json({ok:false,error:'Unsupported exchange. Supported exchanges: Binance and Toobit.'},{status:400});
  if(name==='toobit'&&(credentials.accountType!=='FUTURES'||credentials.environment!=='LIVE'))return NextResponse.json({ok:false,error:'Toobit currently supports LIVE USDT-M Futures read-only connections only.'},{status:400});
  const tested=await exchangeManager.test(name,credentials);
  const userId=await getSessionUserId();
  if(!tested.ok){
   const error=safeConnectionError(tested.message,credentials);
   await audit({userId,action:'CONNECT_EXCHANGE',exchange:name,status:'FAILED',error});
   return NextResponse.json({ok:false,error,connected:false},{status:400,headers:{'Cache-Control':'no-store'}});
  }
  const saved=await saveExchange(userId,name,credentials,tested.permissions||{},true);
  await audit({userId,action:'CONNECT_EXCHANGE',exchange:name,status:'SUCCESS',result:'Connected'});
  return NextResponse.json({ok:true,connected:true,exchange:saved,permissions:tested.permissions},{headers:{'Cache-Control':'no-store'}});
 }catch(e){
  return NextResponse.json({ok:false,error:safeConnectionError(e,credentials)},{status:503,headers:{'Cache-Control':'no-store'}});
 }
}
