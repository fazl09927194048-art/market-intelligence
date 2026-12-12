import {NextResponse} from 'next/server';
import {checkLearningWriteAccess} from '@/lib/learning-auth';
import {runLearningCycle} from '@/lib/learning-orchestrator';
export async function POST(req:Request){
 const access=checkLearningWriteAccess(req);
 if(!access.allowed)return NextResponse.json({ok:false,error:access.configured?'Unauthorized':'Learning write token is not configured.'},{status:access.configured?401:503});
 try{
  const body=await req.json().catch(()=>({}));
  const limit=Math.max(1,Math.min(100,Number(body?.limit)||25));
  return NextResponse.json({ok:true,...await runLearningCycle(limit)});
 }catch(error){return NextResponse.json({ok:false,error:error instanceof Error?error.message:'Learning cycle failed'},{status:500});}
}
