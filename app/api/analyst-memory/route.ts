import { NextRequest, NextResponse } from 'next/server';
import {checkLearningWriteAccess} from '@/lib/learning-auth';
import { consumeRateLimit, tooLarge } from '@/lib/request-guard';
import { getAllAnalystProfiles, getAnalystMemory, initializePersistentMemory, recordAnalystOutcome } from '../../../lib/analyst-memory';
import { ANALYSTS } from '../../../lib/analysts';

export const dynamic = 'force-dynamic';

export async function GET(request: NextRequest) {
  const guard=consumeRateLimit(request,'analyst-memory-read',30);
  if(!guard.allowed)return NextResponse.json({error:'Rate limited'},{status:429,headers:{'Cache-Control':'no-store','Retry-After':String(guard.retryAfter)}});
  await initializePersistentMemory();
  const analystId = request.nextUrl.searchParams.get('analyst');
  if (analystId) {
    const known = ANALYSTS.some(a => a.id === analystId);
    if (!known) return NextResponse.json({ error: 'Unknown analyst' }, { status: 404 });
    return NextResponse.json({ profile: getAllAnalystProfiles([analystId])[0], memories: getAnalystMemory(analystId, 100) }, { headers: { 'Cache-Control': 'no-store' } });
  }
  return NextResponse.json({ profiles: getAllAnalystProfiles(ANALYSTS.map(a => a.id)), count: ANALYSTS.length }, { headers: { 'Cache-Control': 'no-store' } });
}

export async function POST(request: NextRequest) {
  const guard=consumeRateLimit(request,'analyst-memory-write',10);
  if(!guard.allowed)return NextResponse.json({error:'Rate limited'},{status:429,headers:{'Cache-Control':'no-store','Retry-After':String(guard.retryAfter)}});
  if(tooLarge(request,8_192))return NextResponse.json({error:'Request body is too large.'},{status:413,headers:{'Cache-Control':'no-store'}});
  const access=checkLearningWriteAccess(request);
  if(!access.allowed)return NextResponse.json({error:access.configured?'Unauthorized':'Learning write token is not configured.'},{status:access.configured?401:503});
  await initializePersistentMemory();
  try {
    const raw=await request.text();
    if(new TextEncoder().encode(raw).byteLength>8_192)return NextResponse.json({error:'Request body is too large.'},{status:413});
    const body=JSON.parse(raw);
    if(!body||typeof body!=='object'||Array.isArray(body))return NextResponse.json({error:'A JSON object is required.'},{status:400});
    const analystId = String(body?.analystId ?? '');
    if (!ANALYSTS.some(a => a.id === analystId)) return NextResponse.json({ error: 'Unknown analyst' }, { status: 404 });
    const outcome = body?.outcome;
    if (!['WIN', 'LOSS', 'INVALIDATED', 'OPEN'].includes(outcome)) return NextResponse.json({ error: 'Invalid outcome' }, { status: 400 });
    const returnPct = Number(body?.returnPct ?? 0);
    if(!Number.isFinite(returnPct)||Math.abs(returnPct)>100_000)return NextResponse.json({error:'Invalid returnPct'},{status:400});
    const symbol=String(body?.symbol??'UNKNOWN').trim().toUpperCase();
    const regime=String(body?.regime??'UNKNOWN').trim().toUpperCase();
    const lesson=String(body?.lesson??'');
    if(!/^[A-Z0-9_:/.-]{1,30}$/.test(symbol)||!/^[A-Z0-9_ -]{1,40}$/.test(regime)||lesson.length>1_000)return NextResponse.json({error:'Invalid symbol, regime or lesson length'},{status:400});
    const record = recordAnalystOutcome(analystId, symbol, regime, outcome, returnPct, lesson);
    return NextResponse.json({ record, profile: getAllAnalystProfiles([analystId])[0] }, { headers: { 'Cache-Control': 'no-store' } });
  } catch {
    return NextResponse.json({ error: 'Invalid JSON payload' }, { status: 400 });
  }
}
