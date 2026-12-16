import {NextRequest,NextResponse} from 'next/server';
import {getSessionUserId} from '@/lib/exchange/session';
import {listExchanges} from '@/lib/exchange/db';
import {buildExchangeReconciliationPreview} from '@/lib/exchange/reconciliation-preview';
export const dynamic='force-dynamic';
export const revalidate=0;
function sameOrigin(req:NextRequest){const origin=req.headers.get('origin');if(!origin)return true;try{return new URL(origin).host.toLowerCase()===req.nextUrl.host.toLowerCase();}catch{return false;}}
export async function GET(req:NextRequest){
 try{
  if(!sameOrigin(req))return NextResponse.json({ok:false,error:'Cross-origin reconciliation requests are blocked.'},{status:403});
  const userId=await getSessionUserId();
  let exchangeId=String(req.nextUrl.searchParams.get('exchangeId')||'');
  const symbolRaw=req.nextUrl.searchParams.get('symbol');
  const symbol=symbolRaw?symbolRaw.trim().toUpperCase():undefined;
  if(symbol&&!/^[A-Z0-9]{2,30}$/.test(symbol))return NextResponse.json({ok:false,error:'Invalid symbol.'},{status:400});
  if(!exchangeId){const exchanges=await listExchanges(userId);if(exchanges.length!==1)return NextResponse.json({ok:false,error:'Select exchangeId when multiple exchanges are connected.'},{status:409});exchangeId=String(exchanges[0].id);}
  const report=await buildExchangeReconciliationPreview(userId,exchangeId,symbol);
  return NextResponse.json({ok:true,report},{headers:{'Cache-Control':'no-store, max-age=0','Pragma':'no-cache'}});
 }catch(e){return NextResponse.json({ok:false,error:e instanceof Error?e.message:'Read-only reconciliation failed'},{status:502,headers:{'Cache-Control':'no-store'}});}
}
