import { NextResponse } from 'next/server';
import { evaluateDueForecasts } from '@/lib/forecast-snapshots';
import { recordForecastEvaluation } from '@/lib/forecast-evaluation';
import { consumeRateLimit, tooLarge } from '@/lib/request-guard';

export const dynamic='force-dynamic';

function authorized(request:Request){
  const expected=process.env.FORECAST_EVALUATION_TOKEN||process.env.CRON_SECRET;
  if(!expected)return process.env.NODE_ENV!=='production';
  const header=request.headers.get('authorization')||'';
  return header===`Bearer ${expected}`||request.headers.get('x-forecast-evaluation-token')===expected;
}

export async function POST(request:Request){
  const guard=consumeRateLimit(request,'forecast-evaluate',5);
  if(!guard.allowed)return NextResponse.json({error:'RATE_LIMITED'},{status:429,headers:{'Cache-Control':'no-store','Retry-After':String(guard.retryAfter)}});
  if(tooLarge(request,4_096))return NextResponse.json({error:'Request body is too large.'},{status:413,headers:{'Cache-Control':'no-store'}});
  if(!authorized(request))return NextResponse.json({error:'Unauthorized'},{status:401,headers:{'Cache-Control':'no-store'}});
  if(!process.env.DATABASE_URL)return NextResponse.json({enabled:false,evaluated:0,persisted:0},{headers:{'Cache-Control':'no-store'}});
  let body:any={};
  try{const raw=await request.text();if(new TextEncoder().encode(raw).byteLength>4_096)return NextResponse.json({error:'Request body is too large.'},{status:413});if(raw.trim())body=JSON.parse(raw);if(!body||typeof body!=='object'||Array.isArray(body))return NextResponse.json({error:'A JSON object is required.'},{status:400});}catch{return NextResponse.json({error:'Malformed JSON request body.'},{status:400});}
  const limit=body.limit===undefined?25:Number(body.limit);
  if(!Number.isSafeInteger(limit)||limit<1||limit>100)return NextResponse.json({error:'limit must be an integer from 1 to 100.'},{status:400});
  const evaluations=await evaluateDueForecasts(limit);
  let persisted=0;
  for(const evaluation of evaluations)if(await recordForecastEvaluation(evaluation))persisted++;
  return NextResponse.json({enabled:true,evaluated:evaluations.length,persisted,results:evaluations},{headers:{'Cache-Control':'no-store'}});
}
