import {NextRequest,NextResponse} from 'next/server';
import {isSameOriginRequest} from '@/lib/origin-guard';
import crypto from 'node:crypto';
import {getSessionUserId} from '@/lib/exchange/session';
import {consumeRateLimit,readBoundedJsonBody} from '@/lib/request-guard';
import {parseTradeIntent,resolveActiveTrades,createCommand,executeCloseCommand,executeStopAdjustmentCommand} from '@/lib/trade-command-engine';

export const dynamic='force-dynamic';

