import { NextResponse } from 'next/server';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

// Liveness endpoint: confirms the Next.js process can serve requests.
// Market-provider health is deliberately separate so a temporary exchange outage
// never makes a healthy web application appear offline to the PWA reconnect flow.
export async function GET() {
  return NextResponse.json({
    ok: true,
    service: 'market-intelligence',
    status: 'live',
    timestamp: new Date().toISOString(),
  }, {
    status: 200,
    headers: {
      'Cache-Control': 'no-store, no-cache, must-revalidate',
      'Pragma': 'no-cache',
      'X-Health-Check': 'liveness',
    },
  });
}
