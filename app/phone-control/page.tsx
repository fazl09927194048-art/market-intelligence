'use client';
import React,{useEffect,useRef,useState}from'react';

type Overview={configured:boolean;device:any;session:any};
export default function PhoneControlPage(){
 const [o,setO]=useState<Overview|null>(null),[loading,setLoading]=useState(true),[pair,setPair]=useState(''),[mode,setMode]=useState('ASSIST'),[busy,setBusy]=useState(false),[msg,setMsg]=useState(''),[command,setCommand]=useState(''),[confirm,setConfirm]=useState<any>(null);
 const [rtc,setRtc]=useState('OFFLINE'),[stats,setStats]=useState({fps:'—',latency:'—',battery:'—',resolution:'—'}),[iceServers,setIceServers]=useState<RTCIceServer[]>([]);
 const videoRef=useRef<HTMLVideoElement|null>(null),pcRef=useRef<RTCPeerConnection|null>(null),seenRef=useRef<Set<string>>(new Set()),reconnectRef=useRef(0),autoStartRef=useRef(false);

 const load=async()=>{setLoading(true);try{const r=await fetch('/api/phone-control/session',{cache:'no-store'});const j=await r.json();if(!r.ok)throw new Error(j.error||'AUTH_REQUIRED');setO(j);if(j.session?.mode)setMode(String(j.session.mode));if(j.device&&!j.session&&!autoStartRef.current){autoStartRef.current=true;const sr=await fetch('/api/phone-control/session',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action:'start',mode})});const sj=await sr.json();if(sr.ok&&sj.session){setO((x:any)=>x?{...x,session:sj.session}:x);setMsg('PHONE SESSION AUTO-STARTED')}else if(!sr.ok){setMsg(sj.error||'AUTO_START_FAILED')}}}catch(e){setMsg(e instanceof Error?e.message:'FAILED')}finally{setLoading(false)}};
 useEffect(()=>{load();const t=setInterval(load,5000);return()=>clearInterval(t)},[]);

 async function signal(payload:any){if(!o?.session?.session_id)return;await fetch('/api/phone-control/webrtc',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({sessionId:o.session.session_id,payload})})}
 async function startRtc(){
   if(!o?.session?.session_id)return;
   let configuredIceServers:RTCIceServer[]=iceServers.length?iceServers:[{urls:'stun:stun.l.google.com:19302'}];
   try{const cr=await fetch('/api/phone-control/webrtc/config',{cache:'no-store'});const cj=await cr.json();
     if(cj.ok&&Array.isArray(cj.servers)&&cj.servers.length){configuredIceServers=cj.servers;setIceServers(cj.servers)}
   }catch{}

   const oldPc:any=pcRef.current;if(oldPc?.__cleanup)oldPc.__cleanup();oldPc?.close();seenRef.current.clear();
   const pc=new RTCPeerConnection({iceServers:configuredIceServers});
   const pendingCandidates:{candidate:RTCIceCandidateInit;signalId:string}[]=[];const deferredSignalIds=new Set<string>();
   pcRef.current=pc; setRtc('CONNECTING');
   const control=pc.createDataChannel('dro-control');
   const sendQuality=(width:number,height:number,fps:number)=>{if(control.readyState==='open')control.send(JSON.stringify({type:'quality',width,height,fps}))};
   control.onopen=()=>{const portrait=window.innerHeight>window.innerWidth;sendQuality(portrait?720:1280,portrait?1280:720,15)};
   pc.ontrack=e=>{if(videoRef.current&&e.streams[0]){videoRef.current.srcObject=e.streams[0];videoRef.current.play().catch(()=>{})}};
   pc.onicecandidate=e=>{if(e.candidate)signal({candidate:{candidate:e.candidate.candidate,sdpMid:e.candidate.sdpMid,sdpMLineIndex:e.candidate.sdpMLineIndex}})};
   let restartTimer:any=null;
   let reconnectTimer:any=null;
   let stableTimer:any=null;
   let stopped=false;
   let pollTimer:any=null;
   let statTimer:any=null;
   (pc as any).__cleanup=()=>{stopped=true;if(pollTimer)clearTimeout(pollTimer);if(statTimer)clearInterval(statTimer);if(restartTimer)clearTimeout(restartTimer);if(reconnectTimer)clearTimeout(reconnectTimer);if(stableTimer)clearTimeout(stableTimer)};
   pc.onconnectionstatechange=()=>{
     const state=pc.connectionState;
     setRtc(state.toUpperCase());
     if(state==='connected'){
       if(!stableTimer)stableTimer=setTimeout(()=>{stableTimer=null;reconnectRef.current=0},30_000);
       return;
     }
     if(state!=='failed'&&state!=='disconnected')return;
     if(stableTimer){clearTimeout(stableTimer);stableTimer=null}
     if(stopped||reconnectTimer)return;
     if(reconnectRef.current>=5){setRtc('RECONNECT_LIMIT');return}
     reconnectRef.current++;
     reconnectTimer=setTimeout(()=>{reconnectTimer=null;if(pcRef.current===pc&&!stopped)startRtc()},4000);
   };
   pc.oniceconnectionstatechange=()=>{const state=pc.iceConnectionState;if(state==='failed'||state==='disconnected'){if(restartTimer||pc.signalingState!=='stable'||stopped)return;restartTimer=setTimeout(async()=>{restartTimer=null;try{if(pc.signalingState!=='stable'||pcRef.current!==pc||stopped)return;pc.restartIce();const offer=await pc.createOffer({iceRestart:true});await pc.setLocalDescription(offer);await signal({sdp:{type:'offer',sdp:offer.sdp,iceRestart:true}});setRtc('ICE_RESTARTING')}catch{}},1500)}};
   const flushPendingCandidates=async(ackIds:string[])=>{const keep:{candidate:RTCIceCandidateInit;signalId:string}[]=[];for(const item of pendingCandidates){try{await pc.addIceCandidate(item.candidate);deferredSignalIds.delete(item.signalId);ackIds.push(item.signalId)}catch{keep.push(item)}}pendingCandidates.splice(0,pendingCandidates.length,...keep)};
   const poll=async()=>{if(pcRef.current!==pc||stopped)return;try{
     const r=await fetch('/api/phone-control/webrtc?sessionId='+encodeURIComponent(o.session.session_id),{cache:'no-store'});const j=await r.json();
     const ackIds:string[]=[];
     await flushPendingCandidates(ackIds);for(const s of (j.signals||[])){if(seenRef.current.has(s.id)){if(!deferredSignalIds.has(s.id))ackIds.push(s.id);continue}const p=s.payload||{};
       if(p.sdp?.type==='offer'){if(pc.signalingState!=='stable'){ackIds.push(s.id);seenRef.current.add(s.id);continue}await pc.setRemoteDescription({type:'offer',sdp:p.sdp.sdp});await flushPendingCandidates(ackIds);const answer=await pc.createAnswer();await pc.setLocalDescription(answer);await signal({sdp:{type:'answer',sdp:answer.sdp}})}
       if(p.candidate?.candidate){if(pc.remoteDescription){try{await pc.addIceCandidate(p.candidate)}catch{continue}}else{pendingCandidates.push({candidate:p.candidate,signalId:s.id});deferredSignalIds.add(s.id);seenRef.current.add(s.id);continue}}
       seenRef.current.add(s.id);ackIds.push(s.id);
     }
     if(ackIds.length)await fetch('/api/phone-control/webrtc',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({sessionId:o.session.session_id,ackIds})});
   }catch{} if(!stopped&&pcRef.current===pc)pollTimer=setTimeout(poll,800)};poll();
   statTimer=setInterval(async()=>{if(pcRef.current!==pc||stopped){clearInterval(statTimer);return}try{
     const rs=await pc.getStats();rs.forEach((v:any)=>{if(v.type==='inbound-rtp'&&v.kind==='video'){
       const fps=v.framesPerSecond??v.framesDecoded;const w=v.frameWidth,h=v.frameHeight;
       setStats(x=>({...x,fps:fps?String(Math.round(fps)):'—',resolution:w&&h?w+'×'+h:x.resolution,latency:v.jitter?Math.round(v.jitter*1000)+' ms':x.latency}))
     }})
   }catch{}},2000);
 }
 useEffect(()=>{if(o?.session?.session_id){reconnectRef.current=0;startRtc()}return()=>{const pc:any=pcRef.current;if(pc?.__cleanup)pc.__cleanup();pc?.close();pcRef.current=null}},[o?.session?.session_id]);

 async function pairing(){
  if(busy)return;
  setBusy(true);setPair('');setMsg('در حال ساخت کد جفت‌سازی…');
  const controller=new AbortController();const timeout=setTimeout(()=>controller.abort(),15000);
  try{
    const r=await fetch('/api/phone-control/session',{method:'POST',headers:{'Content-Type':'application/json','Cache-Control':'no-store'},cache:'no-store',signal:controller.signal,body:JSON.stringify({action:'pairing-code'})});
    const raw=await r.text();let j:any={};try{j=raw?JSON.parse(raw):{}}catch{}
    if(!r.ok)throw new Error(j.error||j.message||('PAIRING_API_'+r.status));
    if(!j.code||typeof j.code!=='string')throw new Error('PAIRING_CODE_NOT_RETURNED');
    setPair(j.code.trim().toUpperCase());setMsg('کد جفت‌سازی ساخته شد؛ ۱۰ دقیقه اعتبار دارد.');
  }catch(e){
    setMsg(e instanceof DOMException&&e.name==='AbortError'?'زمان پاسخ سرور تمام شد؛ دوباره تلاش کن.':e instanceof Error?e.message:'خطا در ساخت کد جفت‌سازی');
  }finally{clearTimeout(timeout);setBusy(false)}
}
 async function start(){setBusy(true);setMsg('');try{const r=await fetch('/api/phone-control/session',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action:'start',mode})});const j=await r.json();if(!r.ok)throw new Error(j.error||'FAILED');setO(x=>x?{...x,session:j.session}:x);setMsg('PHONE SESSION CREATED')}catch(e){setMsg(e instanceof Error?e.message:'FAILED')}finally{setBusy(false)}}
 async function changeMode(nextMode:string){setMode(nextMode);if(!o?.session?.session_id)return;setBusy(true);try{const r=await fetch('/api/phone-control/session',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action:'mode',mode:nextMode})});const j=await r.json();if(!r.ok)throw new Error(j.error||'MODE_CHANGE_FAILED');setO(x=>x?{...x,session:j.session}:x);setMsg(nextMode==='OBSERVE'?'حالت مشاهده فعال شد؛ همه فرمان‌های در صف لغو شدند.':'حالت کنترل تغییر کرد؛ اجرای فرمان همچنان نیازمند تأیید است.')}catch(e){setMsg(e instanceof Error?e.message:'MODE_CHANGE_FAILED')}finally{setBusy(false)}}

 async function stop(){const pc:any=pcRef.current;if(pc?.__cleanup)pc.__cleanup();pc?.close();pcRef.current=null;await fetch('/api/phone-control/session',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action:'emergency-stop'})});setRtc('STOPPED');autoStartRef.current=true;setMsg('EMERGENCY STOP ACTIVE');await load()}
 async function sendCommand(message:string,confirmed=false,idempotencyKey?:string){if(!message.trim()||!o?.session?.session_id)return;const key=idempotencyKey||crypto.randomUUID();const r=await fetch('/api/phone-control/command',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({message,sessionId:o.session.session_id,mode,confirmed,idempotencyKey:key})});const j=await r.json();if(j.requiresConfirmation){setConfirm({...j,message,idempotencyKey:key});return}if(!r.ok||!j.ok){setMsg(j.error||'PHONE_COMMAND_FAILED');setConfirm(null);return}setMsg(j.text||(j.action?'ACTION QUEUED':'DRO RECEIVED'));if(message===command)setCommand('');setConfirm(null)}
 async function send(confirmed=false){return sendCommand(command,confirmed)}

 return <main className="phoneControl"><header><a href="/settings">← Settings</a><div><small>FLI / DRO</small><h1>DRO PHONE CONTROL</h1><p>کنترل امن گوشی اندروید با DRO</p></div><button onClick={stop}>EMERGENCY STOP</button></header>
 <div className="phoneLayout"><section className="phoneScreen"><div className="screenTop"><b>LIVE ANDROID SCREEN</b><span>{rtc}</span></div><div className="screenViewport"><video ref={videoRef} autoPlay playsInline muted className="phoneLiveVideo"/>{rtc!=='CONNECTED'&&<div className="screenPlaceholder"><strong>📱</strong><b>{loading?'Loading…':'Waiting for live screen'}</b><small>{o?.device?'Android Companion connected. Start screen sharing on the phone.':'Pair the Android Companion first.'}</small></div>}</div><div className="phoneStats"><span>FPS <b>{stats.fps}</b></span><span>LATENCY <b>{stats.latency}</b></span><span>BATTERY <b>{o?.device?.battery??'—'}</b></span><span>RESOLUTION <b>{stats.resolution}</b></span></div><div className="phoneActions"><button onClick={()=>void sendCommand('برگرد عقب')}>‹</button><button onClick={()=>void sendCommand('صفحه اصلی')}>⌂</button><button onClick={()=>void sendCommand('برنامه های اخیر')}>▣</button><button disabled title="Screenshot capture is not connected yet" style={{opacity:.45,cursor:'not-allowed'}}>SCREENSHOT · COMING SOON</button></div></section>
 <section className="droPhoneChat"><div className="chatHead"><div><b>DRO</b><small>Observe → Assist → Autonomous</small></div><select value={mode}onChange={e=>void changeMode(e.target.value)} disabled={busy}><option>OBSERVE</option><option>ASSIST</option><option>AUTONOMOUS</option></select></div><div className="chatBody"><div className="chatMsg"><b>DRO</b><p>{o?.device?'دستگاه مورد اعتماد آماده است. اگر Screen Capture فعال باشد، اتصال Live به‌صورت خودکار برقرار می‌شود.':'هنوز دستگاه مورد اعتمادی جفت نشده است.'}</p></div>{msg&&<div className="chatMsg"><b>SYSTEM</b><p>{msg}</p></div>}</div><div className="chatInput"><input value={command}onChange={e=>setCommand(e.target.value)}onKeyDown={e=>{if(e.key==='Enter')send()}}placeholder="مثلاً: برگرد عقب"/><button onClick={()=>send()}>ارسال</button>{confirm&&<div className="chatMsg"><b>CONFIRMATION</b><p>{confirm.text}</p><button onClick={()=>sendCommand(confirm.message,true,confirm.idempotencyKey)}>تأیید اجرا</button></div>}</div></section></div>
 <section className="setupCard"><h2>Device pairing & session</h2>{o?.device?<><p>✓ دستگاه {o.device.name} قبلاً Trust شده است. برای همان دستگاه معمولاً نیازی به کد جدید نیست؛ اگر اپ توکن جفت‌سازی را از دست داده، می‌توانی کد تازه بسازی و دوباره Pair کنی.</p><button onClick={start}disabled={busy}>RESTART PHONE SESSION</button></>:<p>اپ xXx DRO را نصب کن و کد را داخل اپ وارد کن؛ مجوز Screen Capture را نیز در خود Android تأیید کن.</p>}<button onClick={pairing}disabled={busy}>{busy?'GENERATING…':pair?'GENERATE ANOTHER CODE':'GENERATE PAIRING CODE'}</button>{pair&&<div style={{marginTop:12,fontSize:28,fontWeight:800,letterSpacing:6,textAlign:'center'}}>{pair}</div>}{msg&&<p role="status" style={{overflowWrap:'anywhere'}}>{msg}</p>}</section>
 </main>
}