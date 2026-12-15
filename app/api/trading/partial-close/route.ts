import {NextRequest,NextResponse} from 'next/server';
import {getSessionUserId} from '@/lib/exchange/session';
import {consumeRateLimit,readBoundedJsonBody} from '@/lib/request-guard';
import {createCommand,executeCloseCommand} from '@/lib/trade-command-engine';
export const dynamic='force-dynamic';
function sameOrigin(req:NextRequest){const origin=req.headers.get('origin');if(!origin)return false;try{return new URL(origin).host.toLowerCase()===req.nextUrl.host.toLowerCase();}catch{return false;}}
export async function POST(req:NextRequest){
 try{
  if(!sameOrigin(req)) return NextResponse.json({ok:false,error:'Cross-origin partial-close requests are blocked.'},{status:403});
  const rate=consumeRateLimit(req,'trading-partial-close',10);if(!rate.allowed)return NextResponse.json({ok:false,error:'RATE_LIMITED'},{status:429,headers:{'Cache-Control':'no-store','Retry-After':String(rate.retryAfter)}});
  const parsed=await readBoundedJsonBody<Record<string,unknown>>(req,8_192);if(!parsed.ok)return NextResponse.json({ok:false,error:parsed.error},{status:parsed.status});
  const userId=await getSessionUserId(); const b=parsed.value;
  const tradeId=String(b.tradeId||'').trim(); const pct=Number(b.quantityPct);
  if(tradeId.length>128)return NextResponse.json({ok:false,error:'Invalid tradeId.'},{status:400});
  if(!tradeId||!Number.isFinite(pct)||pct<=0||pct>=100) return NextResponse.json({ok:false,error:'tradeId and quantityPct between 0 and 100 are required.'},{status:400});
  const idempotencyKey=String(b.idempotencyKey||req.headers.get('idempotency-key')||'').trim();
  if(!/^[A-Za-z0-9._:-]{12,128}$/.test(idempotencyKey)) return NextResponse.json({ok:false,error:'A stable idempotencyKey is required for partial-close requests.'},{status:400});
  const command=await createCommand(userId,tradeId,'PARTIAL_CLOSE',{quantityPct:pct},idempotencyKey);
  if(command.status!=='RECEIVED') return NextResponse.json({ok:true,command,execution:'IDEMPOTENT_REPLAY',message:'This partial-close request was already processed; no duplicate order was submitted.'},{headers:{'Cache-Control':'no-store'}});
  const result=await executeCloseCommand(userId,tradeId,'PARTIAL_CLOSE',pct,String(command.id));
  return NextResponse.json({ok:true,result},{headers:{'Cache-Control':'no-store'}});
 }catch(e){return NextResponse.json({ok:false,error:e instanceof Error?e.message:'Partial close failed'},{status:502})}
}