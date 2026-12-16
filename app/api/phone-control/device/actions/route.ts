import {NextRequest,NextResponse} from 'next/server';
import {getDeviceToken} from '@/lib/dro-phone-control';
import {Pool} from 'pg';
import {consumeRateLimit,readBoundedJsonBody} from '@/lib/request-guard';
import {normalizePhoneActionResultState} from '@/lib/phone-action-validation';
let pool:Pool|null=null;
function db(){if(!process.env.DATABASE_URL)return null;if(!pool)pool=new Pool({connectionString:process.env.DATABASE_URL,max:5,ssl:process.env.DATABASE_SSL==='false'?false:{rejectUnauthorized:false}});return pool}
function token(req:NextRequest){const value=req.headers.get('authorization')||'';return value.startsWith('Bearer ')?value.slice(7).trim():''}
export async function GET(req:NextRequest){
 const rate=consumeRateLimit(req,'phone-device-actions-poll',90);
 if(!rate.allowed)return NextResponse.json({ok:false,error:'RATE_LIMITED'},{status:429,headers:{'Retry-After':String(rate.retryAfter),'Cache-Control':'no-store'}});
 const d=await getDeviceToken(token(req)); if(!d)return NextResponse.json({ok:false,error:'DEVICE_UNAUTHORIZED'},{status:401});
 const database=db(); if(!database)return NextResponse.json({ok:false,error:'DATABASE_NOT_CONFIGURED'},{status:503});
 const q=await database.query(`WITH claimed AS (
   SELECT ra.id FROM remote_actions ra
   JOIN dro_phone_sessions s ON s.id=ra.phone_session_id
   WHERE ra.user_id=$1 AND s.device_id=$2 AND ra.state='REQUESTED'
     AND s.ended_at IS NULL AND s.emergency_stopped=FALSE AND s.mode<>'OBSERVE'
   ORDER BY ra.created_at ASC LIMIT 20 FOR UPDATE OF ra SKIP LOCKED
 )
 UPDATE remote_actions ra SET state='EXECUTING',updated_at=NOW()
 FROM claimed WHERE ra.id=claimed.id
 RETURNING ra.id,ra.action_type,ra.payload,ra.state,ra.created_at`,[d.user_id,d.device_id]);
 return NextResponse.json({ok:true,actions:q.rows},{headers:{'Cache-Control':'no-store'}});
}
export async function POST(req:NextRequest){
 const rate=consumeRateLimit(req,'phone-device-actions-result',120);
 if(!rate.allowed)return NextResponse.json({ok:false,error:'RATE_LIMITED'},{status:429,headers:{'Retry-After':String(rate.retryAfter),'Cache-Control':'no-store'}});
 const d=await getDeviceToken(token(req)); if(!d)return NextResponse.json({ok:false,error:'DEVICE_UNAUTHORIZED'},{status:401});
 const parsed=await readBoundedJsonBody<Record<string,unknown>>(req,16_384);
 if(!parsed.ok)return NextResponse.json({ok:false,error:parsed.error},{status:parsed.status});
 const b=parsed.value;if(!b?.actionId)return NextResponse.json({ok:false,error:'ACTION_ID_REQUIRED'},{status:400});
 const database=db();if(!database)return NextResponse.json({ok:false,error:'DATABASE_NOT_CONFIGURED'},{status:503});
 let state:string;try{state=normalizePhoneActionResultState(b.state)}catch(e){return NextResponse.json({ok:false,error:e instanceof Error?e.message:'INVALID_ACTION_RESULT_STATE'},{status:400,headers:{'Cache-Control':'no-store'}})}
 const q=await database.query(`UPDATE remote_actions SET state=$2,updated_at=NOW() WHERE id=$1 AND user_id=$3 AND state IN ('EXECUTING','VERIFYING') AND phone_session_id IN (SELECT id FROM dro_phone_sessions WHERE device_id=$4 AND ended_at IS NULL AND emergency_stopped=FALSE AND mode<>'OBSERVE') RETURNING id`,[String(b.actionId),state,d.user_id,d.device_id]);
 if(!q.rowCount)return NextResponse.json({ok:false,error:'ACTION_NOT_FOUND'},{status:404});
 await database.query(`INSERT INTO remote_action_results(action_id,state,result) VALUES($1,$2,$3)`,[String(b.actionId),state,JSON.stringify(b.result||{})]);
 return NextResponse.json({ok:true},{headers:{'Cache-Control':'no-store'}});
}