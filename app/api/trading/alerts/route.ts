import {NextRequest,NextResponse} from 'next/server';
import {getSessionUserId} from '@/lib/exchange/session';
import {ensureExchangeSchema,db} from '@/lib/exchange/db';
import {consumeRateLimit} from '@/lib/request-guard';
export const dynamic='force-dynamic';
export async function GET(req:NextRequest){
 const rate=consumeRateLimit(req,'trading-alerts',30);if(!rate.allowed)return NextResponse.json({ok:false,error:'RATE_LIMITED'},{status:429,headers:{'Cache-Control':'no-store','Retry-After':String(rate.retryAfter)}});
 try{
  const userId=await getSessionUserId(); await ensureExchangeSchema();
  const raw=req.nextUrl.searchParams.get('limit'),limit=raw===null?50:Number(raw);
  if(!Number.isSafeInteger(limit)||limit<1||limit>100)return NextResponse.json({ok:false,error:'limit must be an integer from 1 to 100.'},{status:400,headers:{'Cache-Control':'no-store'}});
  const r=await db().query("SELECT * FROM trade_alerts WHERE user_id=$1 ORDER BY created_at DESC LIMIT $2",[userId,limit]);
  return NextResponse.json({ok:true,alerts:r.rows},{headers:{'Cache-Control':'no-store'}});
 }catch(e){return NextResponse.json({ok:false,error:e instanceof Error?e.message:'Alerts query failed'},{status:502})}
}