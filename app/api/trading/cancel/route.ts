import {NextRequest,NextResponse} from 'next/server';
import {isSameOriginRequest} from '@/lib/origin-guard';
import {consumeRateLimit,readBoundedJsonBody} from '@/lib/request-guard';
import {getSessionUserId} from '@/lib/exchange/session';
import {getExchange,audit} from '@/lib/exchange/db';
import {exchangeManager} from '@/lib/exchange/manager';
export const dynamic='force-dynamic';

