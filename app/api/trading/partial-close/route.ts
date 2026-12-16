import {NextRequest,NextResponse} from 'next/server';
import {isSameOriginRequest} from '@/lib/origin-guard';
import {getSessionUserId} from '@/lib/exchange/session';
import {consumeRateLimit,readBoundedJsonBody} from '@/lib/request-guard';
import {createCommand,executeCloseCommand} from '@/lib/trade-command-engine';
export const dynamic='force-dynamic';
