import {NextRequest,NextResponse} from 'next/server';
import {consumeRateLimit} from '@/lib/request-guard';
import {getSessionUserId} from '@/lib/exchange/session';
import {ensureExchangeSchema,db} from '@/lib/exchange/db';
export const dynamic='force-dynamic';
export async function GET(req:NextRequest){
 const rate=consumeRateLimit(req,'trading-trade-list',120); if(!rate.allowed)return NextResponse.json({ok:false,error:'RATE_LIMITED'},{status:429,headers:{'Retry-After':String(rate.retryAfter),'Cache-Control':'no-store'}});
 try{
  const userId=await getSessionUserId(); await ensureExchangeSchema();
  const p=req.nextUrl.searchParams, state=p.get('state')?.trim().toUpperCase()||null, symbol=p.get('symbol')?.trim().toUpperCase()||null;
  const rawLimit=p.get('limit'), parsedLimit=rawLimit===null?50:Number(rawLimit);
  if(!Number.isSafeInteger(parsedLimit)||parsedLimit<1||parsedLimit>100)return NextResponse.json({ok:false,error:'limit must be an integer from 1 to 100.'},{status:400});
  if(symbol&&!/^[A-Z0-9]{2,20}$/.test(symbol))return NextResponse.json({ok:false,error:'Invalid symbol filter.'},{status:400});
  if(state&&!/^[A-Z_]{1,32}$/.test(state))return NextResponse.json({ok:false,error:'Invalid state filter.'},{status:400});
  const limit=parsedLimit;
  const args:any[]=[userId]; let where='t.user_id=$1';
  if(state){args.push(state.toUpperCase());where+=` AND t.state=$${args.length}`;}
  if(symbol){args.push(symbol);where+=` AND t.symbol=$${args.length}`;}
  args.push(limit);
  const r=await db().query(`SELECT t.*,e.name AS exchange_name,e.environment,o.status AS order_status FROM trades t LEFT JOIN exchanges e ON e.id=t.exchange_id LEFT JOIN orders o ON o.id=t.order_id WHERE ${where} ORDER BY t.created_at DESC LIMIT $${args.length}`,args);
  return NextResponse.json({ok:true,trades:r.rows},{headers:{'Cache-Control':'no-store'}});
 }catch(e){return NextResponse.json({ok:false,error:e instanceof Error?e.message:'Trade list failed'},{status:502})}
}