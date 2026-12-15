import { NextRequest, NextResponse } from 'next/server';
import { evaluateCandidate, type CandidateMetrics } from '@/lib/dro-evolution';
import { consumeRateLimit, readBoundedJsonBody } from '@/lib/request-guard';

export const dynamic = 'force-dynamic';

function parseMetrics(value: unknown): CandidateMetrics | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const row = value as Record<string, unknown>;
  const accuracy = Number(row.accuracy);
  const winRate = Number(row.winRate);
  const calibrationGap = Number(row.calibrationGap);
  const samples = Number(row.samples);
  if (![accuracy, winRate, calibrationGap, samples].every(Number.isFinite) ||
      accuracy < 0 || accuracy > 100 || winRate < 0 || winRate > 100 ||
      calibrationGap < 0 || calibrationGap > 100 ||
      !Number.isSafeInteger(samples) || samples < 0 || samples > 1_000_000) return null;
  return { accuracy, winRate, calibrationGap, samples };
}

export async function POST(request: NextRequest) {
  const rate = consumeRateLimit(request, 'dro-evolution-evaluate', 20);
  if (!rate.allowed) return NextResponse.json({ ok: false, error: 'RATE_LIMITED' }, {
    status: 429, headers: { 'Retry-After': String(rate.retryAfter), 'Cache-Control': 'no-store' },
  });
  const parsed = await readBoundedJsonBody<Record<string, unknown>>(request, 8_192);
  if (!parsed.ok) return NextResponse.json({ ok: false, error: parsed.error }, { status: parsed.status });
  const candidate = parseMetrics(parsed.value.candidate);
  const baseline = parsed.value.baseline == null ? null : parseMetrics(parsed.value.baseline);
  if (!candidate || (parsed.value.baseline != null && !baseline)) {
    return NextResponse.json({ ok: false, error: 'Candidate/baseline metrics must contain finite values in the supported ranges.' }, { status: 400 });
  }
  const decision = evaluateCandidate(candidate, baseline);
  return NextResponse.json({
    ok: true,
    service: 'DRO Evolution Gate',
    decision,
    rule: 'candidate → evaluation → gate → promote/hold/rollback',
    productionAutoEdit: false,
  }, { headers: { 'Cache-Control': 'no-store' } });
}
