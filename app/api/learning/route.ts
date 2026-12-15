import { NextResponse } from 'next/server';
import type { SignalResult } from '@/lib/signal';
import { evaluateSignal, summarizeLearning, type SignalEvaluation } from '@/lib/learning';
import { consumeRateLimit, readBoundedJsonBody } from '@/lib/request-guard';

export const dynamic = 'force-dynamic';

export async function POST(request: Request) {
  const guard=consumeRateLimit(request,'learning-summary',20);
  if(!guard.allowed)return NextResponse.json({error:'RATE_LIMITED'},{status:429,headers:{'Cache-Control':'no-store','Retry-After':String(guard.retryAfter)}});
  const parsed=await readBoundedJsonBody<{signal?:SignalResult;futurePrices?:number[];evaluations?:SignalEvaluation[];signals?:SignalResult[]}>(request,1_000_000);
  if(!parsed.ok)return NextResponse.json({error:parsed.error},{status:parsed.status,headers:{'Cache-Control':'no-store'}});
  try {
    const body=parsed.value;
    if((body.futurePrices?.length??0)>10_000||(body.evaluations?.length??0)>10_000||(body.signals?.length??0)>10_000)return NextResponse.json({error:'Learning arrays are limited to 10000 items.'},{status:400});
    if (body.signal && Array.isArray(body.futurePrices)) {
      const evaluation = evaluateSignal(body.signal, body.futurePrices);
      const evaluations = [...(body.evaluations ?? []), evaluation];
      return NextResponse.json({ evaluation, metrics: summarizeLearning(evaluations, body.signals ?? [body.signal]) }, { headers: { 'Cache-Control': 'no-store', 'Access-Control-Allow-Origin': '*' } });
    }
    const evaluations = Array.isArray(body.evaluations) ? body.evaluations : [];
    return NextResponse.json({ metrics: summarizeLearning(evaluations, body.signals ?? []) }, { headers: { 'Cache-Control': 'no-store', 'Access-Control-Allow-Origin': '*' } });
  } catch {
    return NextResponse.json({ error: 'Invalid learning payload.' }, { status: 400, headers: { 'Cache-Control': 'no-store', 'Access-Control-Allow-Origin': '*' } });
  }
}
