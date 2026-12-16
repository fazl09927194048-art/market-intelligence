import {NextRequest,NextResponse} from 'next/server';
import {isSameOriginRequest} from '@/lib/origin-guard';
import {consumeRateLimit,readBoundedJsonBody} from '@/lib/request-guard';
import {getSessionUserId} from '@/lib/exchange/session';
import {listExchanges} from '@/lib/exchange/db';
import {reconcileOrderLifecycle,syncActiveTradeValuations} from '@/lib/trade-lifecycle';
import {evaluateTradeExits} from '@/lib/trade-exit-engine';
export const dynamic='force-dynamic';
