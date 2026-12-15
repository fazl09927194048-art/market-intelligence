import {Pool} from 'pg';

let pool:Pool|null=null;
let schemaReady:Promise<void>|null=null;

function db(){
 if(!process.env.DATABASE_URL)throw new Error('Database is not configured');
 if(!pool)pool=new Pool({
  connectionString:process.env.DATABASE_URL,max:5,idleTimeoutMillis:30000,
  connectionTimeoutMillis:5000,
  ssl:process.env.DATABASE_SSL==='false'?false:{rejectUnauthorized:false}
 });
 return pool;
}

/** Schema creation is a cold-start operation, not part of every signaling poll. */
export async function ensureWebRtcSchema(){
 const d=db();
 if(!schemaReady){
  schemaReady=d.query(`
   CREATE TABLE IF NOT EXISTS phone_webrtc_signals (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    session_id UUID NOT NULL REFERENCES dro_phone_sessions(id) ON DELETE CASCADE,
    sender TEXT NOT NULL CHECK (sender IN ('web','device')),
    kind TEXT NOT NULL,
    payload JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
   );
   CREATE INDEX IF NOT EXISTS phone_webrtc_signals_session_idx
    ON phone_webrtc_signals(session_id,created_at)
  `).then(()=>undefined).catch(error=>{schemaReady=null;throw error;});
 }
 await schemaReady;
}

function validateSignalPayload(payload:unknown){
 if(!payload||typeof payload!=='object'||Array.isArray(payload))throw new Error('INVALID_SIGNAL_PAYLOAD');
 const serialized=JSON.stringify(payload);
 if(!serialized||serialized.length>16_384)throw new Error('SIGNAL_PAYLOAD_TOO_LARGE');
 return {value:payload as Record<string,unknown>,serialized};
}
function validSignalIds(ids:unknown){
 if(!Array.isArray(ids))return [];
 return [...new Set(ids.filter((id):id is string=>typeof id==='string'&&
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id)))].slice(0,100);
}

async function authorizedSession(d:any,sessionId:string,party:string,userId?:string,deviceId?:string){
 if(!['web','device'].includes(party))throw new Error('INVALID_SIGNAL_PARTY');
 if(!sessionId||sessionId.length>128)throw new Error('INVALID_SESSION_ID');
 const q=await d.query(
  `SELECT id FROM dro_phone_sessions
   WHERE session_id=$1 AND ended_at IS NULL AND emergency_stopped=FALSE
    AND (($2='web' AND user_id=$3) OR ($2='device' AND device_id=$4))
   LIMIT 1`,
  [sessionId,party,userId||null,deviceId||null]
 );
 if(!q.rows[0])throw new Error('PHONE_SESSION_NOT_AUTHORIZED');
 return String(q.rows[0].id);
}

export async function postSignal(sessionId:string,sender:string,payload:unknown,userId?:string,deviceId?:string){
 const checked=validateSignalPayload(payload);
 const d=db();await ensureWebRtcSchema();
 const internalId=await authorizedSession(d,sessionId,sender,userId,deviceId);
 const kind=String(checked.value.kind||'message').slice(0,80);
 await d.query(
  `INSERT INTO phone_webrtc_signals(session_id,sender,kind,payload)
   VALUES($1,$2,$3,$4::jsonb)`,
  [internalId,sender,kind,checked.serialized]
 );
 // Bound stale signaling rows without deleting messages that a peer has not acknowledged.
 await d.query(`DELETE FROM phone_webrtc_signals WHERE created_at<NOW()-INTERVAL '10 minutes'`);
 return {ok:true};
}

export async function pullSignals(sessionId:string,receiver:string,userId?:string,deviceId?:string){
 const d=db();await ensureWebRtcSchema();
 const internalId=await authorizedSession(d,sessionId,receiver,userId,deviceId);
 const r=await d.query(
  `SELECT id,sender,kind,payload,created_at FROM phone_webrtc_signals
   WHERE session_id=$1 AND sender<>$2
   ORDER BY created_at ASC LIMIT 30`,
  [internalId,receiver]
 );
 // Delivery is at-least-once: peers acknowledge only after receiving the response.
 // This avoids losing SDP/ICE messages when a poll response is interrupted.
 return r.rows;
}

export async function acknowledgeSignals(sessionId:string,receiver:string,ids:unknown,userId?:string,deviceId?:string){
 const cleanIds=validSignalIds(ids);
 if(!cleanIds.length)return {ok:true,acknowledged:0};
 const d=db();await ensureWebRtcSchema();
 const internalId=await authorizedSession(d,sessionId,receiver,userId,deviceId);
 const result=await d.query(
  `DELETE FROM phone_webrtc_signals
   WHERE session_id=$1 AND sender<>$2 AND id=ANY($3::uuid[])
   RETURNING id`,
  [internalId,receiver,cleanIds]
 );
 return {ok:true,acknowledged:result.rowCount||0};
}
