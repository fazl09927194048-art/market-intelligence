function modeWillBeAutonomous(requested:unknown,risk:any){return String(risk.execution_mode||requested||'PAPER').toUpperCase()==='AUTONOMOUS'}
import {isSameOriginRequest} from '@/lib/origin-guard';
import {NextRequest,NextResponse} from 'next/server';
import {consumeRateLimit,readBoundedJsonBody} from '@/lib/request-guard';
import crypto from 'node:crypto';
import {getSessionUserId} from '@/lib/exchange/session';
import {getExchange,ensureExchangeSchema,db,audit,getTradingRisk} from '@/lib/exchange/db';
import {runIntelligenceCycle} from '@/lib/intelligence-loop';
import {calculateDynamicRisk} from '@/lib/dynamic-risk-engine';
import {exchangeManager} from '@/lib/exchange/manager';
import {calculateOrderNotional} from '@/lib/order-pricing';
import {isWithinPositionLimit,orderAddsExposure} from '@/lib/exchange/position-exposure';
export const dynamic='force-dynamic';
function num(v:unknown){const n=Number(v);return Number.isFinite(n)?n:undefined}
