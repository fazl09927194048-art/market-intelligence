import { NextRequest, NextResponse } from 'next/server';
import { evaluateCandidate } from '@/lib/dro-evolution';
import { consumeRateLimit, readBoundedJsonBody } from '@/lib/request-guard';

export const dynamic = 'force-dynamic';

export async function POST(request: NextRequest) {
  const rate=consumeRateLimit(request,'dro-evolution-evaluate',20);
  if(!rate.allowed)return NextResponse.json({ok:false,error:'RATE_LIMITED'},{status:429,headers:{'Retry-After':String(rate.retryAfter),'Cache-Control':'no-store'}});
  try {
    const parsed=await readBoundedJsonBody<Record<string,unknown>>(request,8_192);
    if(!parsed.ok)return NextResponse.json({ok:false,error:parsed.error},{status:parsed.status});
    const body=parsed.value;
    const candidate = body?.candidate;
    const baseline = body?.baseline ?? null;
    if (!candidate || typeof candidate.accuracy !== 'number' || typeof candidate.winRate !== 'number' ||
        typeof candidate.calibrationGap !== 'number' || typeof candidate.samples !== 'number') {
      return NextResponse.json({ ok:false, error:'Candidate metrics are incomplete.' }, {status:400});
    }
    const decision = evaluateCandidate(candidate, baseline);
    return NextResponse.json({
      ok:true,
      service:'DRO Evolution Gate',
      decision,
      rule:'candidate → evaluation → gate → promote/hold/rollback',
      productionAutoEdit:false,
    }, {headers:{'Cache-Control':'no-store'}});
  } catch {
    return NextResponse.json({ok:false,error:'Invalid evolution payload.'},{status:400});
  }
}
