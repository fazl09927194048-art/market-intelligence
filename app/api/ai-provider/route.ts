import { NextRequest, NextResponse } from 'next/server';
import { getSessionUserId } from '@/lib/exchange/session';
import { consumeRateLimit } from '@/lib/request-guard';
import { isSameOriginRequest } from '@/lib/origin-guard';
import { getDroAiProviderConfig, publicDroAiConfig, saveDroAiProviderConfig } from '@/lib/dro-ai-provider';

export const dynamic = 'force-dynamic';
const noStore = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: { 'Cache-Control': 'no-store', Pragma: 'no-cache' } });

export async function GET() {
  try {
    const config = await getDroAiProviderConfig(await getSessionUserId());
    return noStore({ ok: true, settings: publicDroAiConfig(config), storage: process.env.DATABASE_URL ? 'database' : 'unavailable' });
  } catch {
    return noStore({ ok: false, error: 'DRO AI settings are unavailable.' }, 503);
  }
}

export async function POST(request: NextRequest) {
  if (!isSameOriginRequest(request)) return noStore({ ok: false, error: 'Cross-origin settings changes are blocked.' }, 403);
  const rate = consumeRateLimit(request, 'dro-ai-provider-settings', 8);
  if (!rate.allowed) return noStore({ ok: false, error: 'RATE_LIMITED', retryAfter: rate.retryAfter }, 429);
  try {
    const input = await request.json();
    const userId = await getSessionUserId();
    if (input?.action === 'test') {
      const config = await getDroAiProviderConfig(userId);
      if (!config.apiKey) return noStore({ ok: false, error: 'API key is not configured.' }, 400);
      const started = Date.now();
      const response = await fetch(config.baseUrl.replace(/\/+$/, '') + '/chat/completions', {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: 'Bearer ' + config.apiKey },
        body: JSON.stringify({ model: config.chatModel, temperature: 0, max_tokens: 32, messages: [{ role: 'user', content: 'Reply with exactly: DRO connection verified.' }] }),
        cache: 'no-store',
        signal: AbortSignal.timeout(15000),
      });
      if (!response.ok) {
        const detail = (await response.text().catch(() => '')).slice(0, 180);
        return noStore({ ok: false, error: 'Provider test failed with HTTP ' + response.status + (detail ? ': ' + detail.replace(config.apiKey, '[REDACTED]') : '') }, 502);
      }
      const payload: any = await response.json();
      const reply = payload?.choices?.[0]?.message?.content;
      if (typeof reply !== 'string' || !reply.trim()) return noStore({ ok: false, error: 'Provider responded but returned no text.' }, 502);
      return noStore({ ok: true, tested: true, model: config.chatModel, latencyMs: Date.now() - started, message: 'DRO AI provider connection verified.' });
    }
    const settings = await saveDroAiProviderConfig(userId, input || {});
    return noStore({ ok: true, settings, message: 'DRO AI settings saved securely.' });
  } catch (error) {
    return noStore({ ok: false, error: error instanceof Error ? error.message : 'Could not save DRO AI settings.' }, 400);
  }
}
