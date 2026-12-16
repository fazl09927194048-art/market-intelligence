import {NextResponse} from 'next/server';
import {checkLearningWriteAccess} from '@/lib/learning-auth';
import {runLearningCycle} from '@/lib/learning-orchestrator';
import {consumeRateLimit,readBoundedJsonBody} from '@/lib/request-guard';
export async function POST(req:Request){
 const rate=consumeRateLimit(req,'learning-cycle',2);if(!rate.allowed)return NextResponse.json({ok:false,error:'RATE_LIMITED'},{status:429,headers:{'Cache-Control':'no-store','Retry-After':String(rate.retryAfter)}});
 const access=checkLearningWriteAccess(req);
 if(!access.allowed)return NextResponse.json({ok:false,error:access.configured?'Unauthorized':'Learning write token is not configured.'},{status:access.configured?401:503});
 try{
  const parsed=await readBoundedJsonBody<Record<string,unknown>>(req,4_096);if(!parsed.ok)return NextResponse.json({ok:false,error:parsed.error},{status:parsed.status});
  const body=parsed.value;
  const limit=body.limit===undefined?25:Number(body.limit);
  if(!Number.isSafeInteger(limit)||limit<1||limit>100)return NextResponse.json({ok:false,error:'limit must be an integer from 1 to 100.'},{status:400});
  return NextResponse.json({ok:true,...await runLearningCycle(limit)});
 }catch(error){return NextResponse.json({ok:false,error:error instanceof Error?error.message:'Learning cycle failed'},{status:500});}
}
