import { NextRequest, NextResponse } from 'next/server';
import {checkLearningWriteAccess} from '@/lib/learning-auth';
import { persistEvaluation, getPersistentMetrics } from '@/lib/dro-learning-db';
import { evaluatePrediction, getLearningMetrics, listPredictions, getEvolutionSnapshot } from '@/lib/dro-learning';
import { consumeRateLimit, readBoundedJsonBody } from '@/lib/request-guard';

export const dynamic = 'force-dynamic';

function clean(value: unknown, max = 40) {
  return String(value ?? '').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, max);
}

export async function GET(request: NextRequest) {
  const rate=consumeRateLimit(request,'dro-learning-read',60);
  if(!rate.allowed)return NextResponse.json({ok:false,error:'RATE_LIMITED'},{status:429,headers:{'Retry-After':String(rate.retryAfter),'Cache-Control':'no-store'}});
  const symbol = clean(request.nextUrl.searchParams.get('symbol') || '');
  return NextResponse.json({
    ok: true,
    service: 'DRO Learning Core',
    metrics: (await getPersistentMetrics(symbol || undefined)) ?? getLearningMetrics(symbol || undefined),
    evolution: getEvolutionSnapshot(symbol || undefined),
    recent: listPredictions(symbol || undefined),
  }, { headers: { 'Cache-Control': 'no-store' } });
}

export async function POST(request: NextRequest) {
  const rate=consumeRateLimit(request,'dro-learning-write',30);
  if(!rate.allowed)return NextResponse.json({ok:false,error:'RATE_LIMITED'},{status:429,headers:{'Retry-After':String(rate.retryAfter),'Cache-Control':'no-store'}});
  const access=checkLearningWriteAccess(request);
  if(!access.allowed)return NextResponse.json({ok:false,error:access.configured?'Unauthorized':'Learning write token is not configured.'},{status:access.configured?401:503});
  try {
    const parsed=await readBoundedJsonBody<Record<string,unknown>>(request,8_192);
    if(!parsed.ok)return NextResponse.json({ok:false,error:parsed.error},{status:parsed.status});
    const body=parsed.value;
    const predictionId = clean(body?.predictionId, 80);
    const actualDirection = clean(body?.actualDirection, 20).toUpperCase();
    const outcome = clean(body?.outcome, 20).toUpperCase();
    if (!predictionId || !actualDirection || !['WIN', 'LOSS', 'NEUTRAL'].includes(outcome)) {
      return NextResponse.json({ ok: false, error: 'predictionId, actualDirection and outcome are required.' }, { status: 400 });
    }
    const evaluated = evaluatePrediction(predictionId, actualDirection, outcome as 'WIN' | 'LOSS' | 'NEUTRAL');
    if (!evaluated) return NextResponse.json({ ok: false, error: 'Prediction not found.' }, { status: 404 });
    void persistEvaluation(evaluated).catch(() => undefined);
    return NextResponse.json({
      ok: true,
      evaluated,
      metrics: getLearningMetrics(evaluated.symbol),
    }, { headers: { 'Cache-Control': 'no-store' } });
  } catch {
    return NextResponse.json({ ok: false, error: 'Invalid learning feedback payload.' }, { status: 400 });
  }
}
