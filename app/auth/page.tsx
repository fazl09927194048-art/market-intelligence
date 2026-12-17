'use client';
import React,{useEffect,useState} from 'react';
import Link from 'next/link';

type User={id:string;name:string;email:string;accountTokenHint?:string|null;createdAt:string};
export default function AuthPage(){
  const [mode,setMode]=useState<'login'|'register'>('register');
  const [user,setUser]=useState<User|null>(null);
  const [name,setName]=useState(''),[accountToken,setAccountToken]=useState(''),[password,setPassword]=useState('');
  const [issuedToken,setIssuedToken]=useState('');
  const [challengeToken,setChallengeToken]=useState(''),[twoFactorCode,setTwoFactorCode]=useState('');
  const [error,setError]=useState(''),[notice,setNotice]=useState(''),[busy,setBusy]=useState(false),[copied,setCopied]=useState(false);
  const load=async()=>{try{const r=await fetch('/api/auth/me',{cache:'no-store'});const j=await r.json();if(j.authenticated)setUser(j.user)}catch{}};
  useEffect(()=>{load()},[]);
  const submit=async(e:React.FormEvent)=>{
    e.preventDefault();setBusy(true);setError('');setNotice('');
    try{
      const endpoint=mode==='register'?'/api/auth/register':'/api/auth/login';
      const payload=mode==='register'?{name,password}:{identifier:accountToken,password};
      const r=await fetch(endpoint,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(payload)});
      const j=await r.json();if(!r.ok)throw new Error(j.error||'عملیات انجام نشد');
      if(mode==='register'){
        setIssuedToken(j.accountToken);
        setAccountToken(j.accountToken);
        setPassword('');
        setMode('login');
        setNotice('حساب ساخته شد. توکن ۲۵۰ رقمی را همین حالا در جای امن ذخیره کن؛ بعداً دوباره نمایش داده نمی‌شود.');
      }else if(j.challengeRequired){
        setChallengeToken(j.challengeToken);setPassword('');setNotice('رمز عبور تأیید شد؛ کد Authenticator یا یکی از کدهای بازیابی را وارد کن.');
      }else{
        setUser(j.user);setPassword('');setNotice('ورود امن با موفقیت انجام شد.');
      }
    }catch(e){setError(e instanceof Error?e.message:'خطای ناشناخته')}finally{setBusy(false)}
  };
  const verifySecondFactor=async(e:React.FormEvent)=>{
    e.preventDefault();setBusy(true);setError('');setNotice('');
    try{
      const r=await fetch('/api/auth/login/verify-2fa',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({challengeToken,code:twoFactorCode})});
      const j=await r.json();if(!r.ok)throw new Error(j.error||'تأیید دومرحله‌ای انجام نشد');
      setUser(j.user);setChallengeToken('');setTwoFactorCode('');setNotice('ورود دومرحله‌ای با موفقیت انجام شد.');
    }catch(e){setError(e instanceof Error?e.message:'خطای ناشناخته')}finally{setBusy(false)}
  };
  const logout=async()=>{setBusy(true);try{await fetch('/api/auth/logout',{method:'POST'});setUser(null);setNotice('از حساب خارج شدی.')}finally{setBusy(false)}};
  const copy=async()=>{try{await navigator.clipboard.writeText(issuedToken);setCopied(true)}catch{setError('کپی خودکار ممکن نیست؛ توکن را دستی انتخاب و ذخیره کن.')}};
  const field:React.CSSProperties={width:'100%',boxSizing:'border-box',padding:'15px 14px',borderRadius:12,border:'1px solid #293747',background:'#080d14',color:'#f4f7fb',fontSize:15,outline:'none'};
  const action:React.CSSProperties={padding:15,border:0,borderRadius:12,background:'#7cf0ad',color:'#06120b',fontWeight:900,fontSize:15,cursor:'pointer'};
  return <main dir="rtl" style={{minHeight:'100vh',display:'grid',placeItems:'center',padding:20,background:'radial-gradient(ellipse at 50% 0%,#12251e 0%,#070a10 58%)',color:'#f4f7fb',fontFamily:'system-ui'}}>
    <section style={{width:'100%',maxWidth:540,border:'1px solid #26352f',borderRadius:24,padding:26,background:'#0b1118',boxShadow:'0 25px 90px #0009'}}>
      <Link href="/" style={{color:'#9aa6b2',textDecoration:'none'}}>← بازگشت به DRO</Link>
      <div style={{marginTop:24,color:'#83e9ac',fontSize:12,fontWeight:800,letterSpacing:2}}>DRO · IDENTITY VAULT</div>
      <h1 style={{fontSize:30,margin:'8px 0'}}>هویت امن DRO</h1>
      <p style={{color:'#96a3b2',lineHeight:1.9,marginTop:0}}>هر حساب یک شناسه محرمانه مستقل دارد. برای ورود فقط توکن حساب و رمز عبور لازم است.</p>
      {user?<div style={{display:'grid',gap:14}}>
        <div style={{padding:16,border:'1px solid #294536',borderRadius:14,background:'#0b1a13'}}><div style={{color:'#91a99b',fontSize:12}}>وضعیت حساب</div><b style={{display:'block',fontSize:20,marginTop:6}}>فعال و واردشده ✓</b><div style={{color:'#b6c8bd',marginTop:6}}>{user.name}</div></div>
        <div style={{padding:14,border:'1px solid #263747',borderRadius:12}}><small style={{color:'#94a1af'}}>شناسه حساب</small><div style={{direction:'ltr',textAlign:'left',fontFamily:'monospace',letterSpacing:2,marginTop:7}}>••••••••••••{user.accountTokenHint||'••••••'}</div><small style={{color:'#778696'}}>فقط ۶ رقم پایانی نمایش داده می‌شود.</small></div>
        <Link href="/settings" style={{...action,textAlign:'center',textDecoration:'none'}}>مدیریت امنیت در تنظیمات</Link>
        <button onClick={logout} disabled={busy} style={{...action,background:'#222d38',color:'#f4f7fb'}}>خروج از حساب</button>
      </div>:challengeToken?<div style={{display:'grid',gap:14,marginTop:20}}>
        <h2 style={{margin:0}}>تأیید دومرحله‌ای</h2>
        <p style={{color:'#96a3b2',lineHeight:1.8}}>کد ۶ رقمی اپ Authenticator یا یک کد بازیابی استفاده‌نشده را وارد کن. این درخواست پس از ۵ دقیقه منقضی می‌شود.</p>
        <form onSubmit={verifySecondFactor} style={{display:'grid',gap:13}}>
          <input required autoComplete="one-time-code" maxLength={32} placeholder="کد Authenticator یا بازیابی" value={twoFactorCode} onChange={e=>setTwoFactorCode(e.target.value.replace(/[^a-zA-Z0-9-]/g,'').slice(0,32))} style={{...field,direction:'ltr',textAlign:'left',fontFamily:'monospace'}}/>
          <button disabled={busy||twoFactorCode.length<6} style={action}>{busy?'در حال بررسی…':'تأیید و ورود'}</button>
        </form>
        <button onClick={()=>{setChallengeToken('');setTwoFactorCode('');setNotice('برای ورود دوباره توکن و رمز را وارد کن.')}} style={{...action,background:'#222d38',color:'#f4f7fb'}}>لغو و بازگشت</button>
      </div>:<>
        <div style={{display:'flex',gap:8,margin:'22px 0 16px'}}>
          <button onClick={()=>{setMode('register');setError('');setNotice('');setIssuedToken('')}} style={{flex:1,padding:12,borderRadius:11,border:'1px solid #34463d',background:mode==='register'?'#183426':'#0a1017',color:'#fff'}}>ساخت حساب جدید</button>
          <button onClick={()=>{setMode('login');setError('');setNotice('');setIssuedToken('')}} style={{flex:1,padding:12,borderRadius:11,border:'1px solid #34463d',background:mode==='login'?'#183426':'#0a1017',color:'#fff'}}>ورود</button>
        </div>
        <form onSubmit={submit} style={{display:'grid',gap:13}}>
          {mode==='register'?<input required minLength={2} maxLength={80} autoComplete="name" placeholder="نام نمایشی" value={name} onChange={e=>setName(e.target.value)} style={field}/>:<input required inputMode="numeric" autoComplete="username" maxLength={250} minLength={250} placeholder="توکن اختصاصی ۲۵۰ رقمی" value={accountToken} onChange={e=>setAccountToken(e.target.value.replace(/\D/g,'').slice(0,250))} style={{...field,direction:'ltr',textAlign:'left',fontFamily:'monospace',letterSpacing:1}}/>}
          <input required minLength={10} maxLength={128} type="password" autoComplete={mode==='register'?'new-password':'current-password'} placeholder="رمز عبور — حداقل ۱۰ کاراکتر" value={password} onChange={e=>setPassword(e.target.value)} style={field}/>
          {mode==='register'&&<div style={{color:'#8d9ba9',fontSize:12,lineHeight:1.8}}>پس از ساخت، یک توکن ۲۵۰ رقمی تصادفی صادر می‌شود. آن را آفلاین و امن نگه دار؛ بدون آن امکان ورود عادی وجود ندارد.</div>}
          <button disabled={busy||(mode==='login'&&accountToken.length!==250)||password.length<10} style={{...action,opacity:busy ? 0.65 : 1}}>{busy?'در حال پردازش…':mode==='register'?'ایجاد هویت DRO':'ورود امن به DRO'}</button>
        </form>
        {issuedToken&&<div style={{marginTop:18,padding:16,border:'1px solid #8a7136',borderRadius:14,background:'#211b0d'}}>
          <b style={{color:'#f4d58c'}}>توکن حساب — فقط همین یک‌بار</b>
          <p style={{color:'#c6b88f',fontSize:12,lineHeight:1.8}}>این شناسه را در Password Manager یا محل آفلاین امن ذخیره کن. از ارسال آن برای دیگران خودداری کن.</p>
          <textarea readOnly value={issuedToken} rows={5} style={{...field,direction:'ltr',textAlign:'left',fontFamily:'monospace',fontSize:13,resize:'vertical'}}/>
          <button onClick={copy} style={{...action,width:'100%',marginTop:10,background:'#f1d58e'}}>{copied?'توکن کپی شد ✓':'کپی توکن ۲۵۰ رقمی'}</button>
        </div>}
      </>}
      {(notice||error)&&<p role="status" style={{marginTop:16,color:error?'#ff9292':'#85eab0',lineHeight:1.8}}>{error||notice}</p>}
      <div style={{marginTop:22,paddingTop:15,borderTop:'1px solid #202b35',color:'#778696',fontSize:11,lineHeight:1.9}}>امنیت: شناسه و رمز عبور به‌صورت هش در پایگاه داده نگهداری می‌شوند؛ نشست ورود با کوکی HttpOnly امضا‌شده مدیریت می‌شود. توکن حساب را با رمز عبور یا کلید صرافی اشتباه نگیر.</div>
    </section>
  </main>
}
