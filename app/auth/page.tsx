'use client';
import React,{useEffect,useState} from 'react';
import Link from 'next/link';

type User={id:string;name:string;email:string;phone:string|null;emailVerified:boolean;phoneVerified:boolean;createdAt:string;lastLoginAt?:string|null};

export default function AuthPage(){
  const [mode,setMode]=useState<'login'|'register'>('register');
  const [accountToken,setAccountToken]=useState('');
  const [user,setUser]=useState<User|null>(null);
  const [name,setName]=useState('');
  const [email,setEmail]=useState('');
  const [password,setPassword]=useState('');
  const [identifier,setIdentifier]=useState('');
  const [verifyChannel,setVerifyChannel]=useState<'email'|'phone'>('email');
  const [verifyCode,setVerifyCode]=useState('');
  const [verifyTarget,setVerifyTarget]=useState('');
  const [error,setError]=useState('');
  const [notice,setNotice]=useState('');
  const [busy,setBusy]=useState(false);
  const [sessionLoading,setSessionLoading]=useState(true);

  const load=async()=>{
    try{
      const r=await fetch('/api/auth/me',{cache:'no-store'});
      const j=await r.json();
      if(!r.ok)throw new Error(j.error||'وضعیت حساب دریافت نشد');
      setUser(j.authenticated?j.user:null);
    }catch(e){
      setError(e instanceof Error?e.message:'ارتباط با سرویس حساب برقرار نشد');
    }finally{
      setSessionLoading(false);
    }
  };
  useEffect(()=>{void load()},[]);

  const sendCode=async(channel:'email'|'phone',target:string)=>{
    setBusy(true);setError('');setNotice('');
    try{
      const r=await fetch('/api/auth/verification/send',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({channel,identifier:target})});
      const j=await r.json();
      if(!r.ok)throw new Error(j.error||'ارسال کد انجام نشد');
      setVerifyChannel(channel);setVerifyTarget(target);
      setNotice(j.alreadyVerified?'این مورد قبلاً تأیید شده است':'کد تأیید ارسال شد. کد ۶ رقمی را وارد کن.');
    }catch(e){
      setError(e instanceof Error?e.message:'ارسال کد ناموفق بود');
    }finally{
      setBusy(false);
    }
  };

  const checkCode=async()=>{
    setBusy(true);setError('');setNotice('');
    try{
      const r=await fetch('/api/auth/verification/check',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({channel:verifyChannel,identifier:verifyTarget,code:verifyCode})});
      const j=await r.json();
      if(!r.ok)throw new Error(j.error||'کد نادرست است');
      setNotice('تأیید با موفقیت انجام شد.');
      setVerifyCode('');
      await load();
    }catch(e){
      setError(e instanceof Error?e.message:'تأیید کد ناموفق بود');
    }finally{
      setBusy(false);
    }
  };

  const submit=async(e:React.FormEvent)=>{
    e.preventDefault();setBusy(true);setError('');setNotice('');
    try{
      const endpoint=mode==='register'?'/api/auth/register':'/api/auth/login';
      const payload=mode==='register'?{name,email,password}:{identifier,password};
      const r=await fetch(endpoint,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(payload)});
      const j=await r.json();
      if(!r.ok)throw new Error(j.error||'درخواست انجام نشد');
      if(mode==='register'){
        setUser(j.user);
        setAccountToken(String(j.accountToken||''));
        setIdentifier(email.trim());
        setVerifyChannel('email');
        setVerifyTarget(email.trim());
        setPassword('');
        setNotice('حساب ساخته شد و نشست امن فعال شد. توکن ۲۵۰ رقمی را در جای امن ذخیره کن.');
        await sendCode('email',email.trim());
      }else{
        const next=new URLSearchParams(window.location.search).get('next');
        const destination=next&&next.startsWith('/')&&!next.startsWith('//')?next:'/';
        window.location.replace(destination);
      }
    }catch(e){
      setError(e instanceof Error?e.message:'خطا در پردازش حساب');
    }finally{
      setBusy(false);
    }
  };

  const logout=async()=>{
    setBusy(true);setError('');setNotice('');
    try{
      const r=await fetch('/api/auth/logout',{method:'POST'});
      const j=await r.json().catch(()=>({}));
      if(!r.ok)throw new Error(j.error||'خروج از حساب انجام نشد');
      setUser(null);setAccountToken('');setVerifyTarget('');setVerifyCode('');
      setNotice('با موفقیت از حساب خارج شدی.');
    }catch(e){
      setError(e instanceof Error?e.message:'خروج از حساب ناموفق بود');
    }finally{
      setBusy(false);
    }
  };

  const copyToken=async()=>{
    try{
      await navigator.clipboard.writeText(accountToken);
      setNotice('توکن حساب کپی شد؛ آن را در جای امن نگه دار.');
    }catch{
      setError('کپی خودکار انجام نشد؛ توکن را دستی انتخاب و کپی کن.');
    }
  };

  return <main dir="rtl" style={{minHeight:'100vh',display:'grid',placeItems:'center',padding:24,background:'#07090d',color:'#f4f7fb',fontFamily:'system-ui'}}>
    <section style={{width:'100%',maxWidth:560,border:'1px solid #202630',borderRadius:24,padding:28,background:'#0d1118',boxShadow:'0 20px 80px #0008'}}>
      <Link href="/" style={{color:'#9aa6b2',textDecoration:'none'}}>← FLI / DRO</Link>
      <h1 style={{fontSize:32,margin:'22px 0 8px'}}>حساب DRO</h1>
      {sessionLoading?<p role="status" style={{color:'#9aa6b2'}}>در حال بررسی نشست حساب…</p>:user?<>
        <p style={{color:'#9aa6b2'}}>حساب شما فعال است.</p>
        {(notice||error)&&<p role={error?'alert':'status'} style={{marginTop:14,color:error?'#ff8d8d':'#7ee2a8'}}>{error||notice}</p>}
        <div style={{display:'grid',gap:10,marginTop:22}}>
          {[['شناسه حساب',user.id],['نام',user.name],['ایمیل',user.email],['تأیید ایمیل',user.emailVerified?'تأیید شده ✓':'تأیید نشده']].map(([k,v])=><div key={k} style={{padding:14,border:'1px solid #242b36',borderRadius:14}}><small style={{color:'#7f8a98'}}>{k}</small><div style={{overflowWrap:'anywhere'}}>{v}</div></div>)}
        </div>
        {accountToken&&<div style={{marginTop:16,padding:14,border:'1px solid #5b5231',borderRadius:14,background:'#19170f'}}>
          <strong style={{color:'#f5d98b'}}>توکن اختصاصی حساب — ۲۵۰ رقم</strong>
          <p style={{fontSize:12,color:'#c7b98e',lineHeight:1.8}}>این توکن فقط هنگام ساخت حساب نمایش داده می‌شود. آن را در جای امن نگه دار؛ برای ورود همراه رمز عبور قابل استفاده است.</p>
          <textarea readOnly value={accountToken} rows={5} style={{width:'100%',resize:'vertical',padding:10,borderRadius:10,border:'1px solid #5b5231',background:'#0b0c0d',color:'#f5e7b6',fontSize:12,overflowWrap:'anywhere'}}/>
          <button type="button" onClick={()=>void copyToken()} style={{marginTop:8,padding:10,borderRadius:10,border:0,cursor:'pointer'}}>کپی توکن حساب</button>
        </div>}
        <a href="/" style={{display:'block',marginTop:16,padding:13,borderRadius:12,background:'#18372a',color:'#baf2ce',textAlign:'center',textDecoration:'none',fontWeight:700}}>ورود به محیط DRO ←</a>
        {!user.emailVerified&&<button disabled={busy} onClick={()=>void sendCode('email',user.email)} style={{marginTop:14,width:'100%',padding:13,borderRadius:12,border:'1px solid #303846',background:'#141a23',color:'#fff',cursor:'pointer'}}>ارسال کد تأیید ایمیل</button>}
        {verifyTarget&&<div style={{marginTop:16,display:'grid',gap:10}}>
          <input inputMode="numeric" autoComplete="one-time-code" maxLength={6} placeholder="کد ۶ رقمی" value={verifyCode} onChange={e=>setVerifyCode(e.target.value.replace(/\D/g,'').slice(0,6))}/>
          <button disabled={busy||verifyCode.length!==6} onClick={()=>void checkCode()} style={{padding:13,border:0,borderRadius:12,cursor:'pointer'}}>تأیید کد</button>
          <button disabled={busy} onClick={()=>void sendCode(verifyChannel,verifyTarget)} style={{padding:10,border:'1px solid #303846',borderRadius:10,background:'transparent',color:'#cbd5e1'}}>ارسال مجدد کد</button>
        </div>}
        <button disabled={busy} onClick={()=>void logout()} style={{marginTop:18,width:'100%',padding:13,borderRadius:12,border:0,cursor:'pointer'}}>{busy?'در حال خروج…':'خروج از حساب'}</button>
      </>:<>
        <div style={{display:'flex',gap:8,margin:'20px 0'}}>
          <button onClick={()=>{setMode('register');setError('');setNotice('')}} style={{flex:1,padding:12,borderRadius:12,border:'1px solid #303846',background:mode==='register'?'#1a2230':'transparent',color:'#fff'}}>ثبت‌نام</button>
          <button onClick={()=>{setMode('login');setError('');setNotice('')}} style={{flex:1,padding:12,borderRadius:12,border:'1px solid #303846',background:mode==='login'?'#1a2230':'transparent',color:'#fff'}}>ورود</button>
        </div>
        <form onSubmit={submit} style={{display:'grid',gap:12}}>
          {mode==='register'&&<>
            <input required minLength={2} maxLength={80} placeholder="نام و نام خانوادگی" value={name} onChange={e=>setName(e.target.value)}/>
            <input required type="email" placeholder="ایمیل" value={email} onChange={e=>setEmail(e.target.value)}/>
          </>}
          {mode==='login'&&<input required maxLength={250} placeholder="ایمیل، شماره تلفن یا توکن ۲۵۰ رقمی" value={identifier} onChange={e=>setIdentifier(e.target.value)}/>}
          <input required minLength={8} maxLength={128} type="password" autoComplete={mode==='register'?'new-password':'current-password'} placeholder="رمز عبور (حداقل ۸ کاراکتر)" value={password} onChange={e=>setPassword(e.target.value)}/>
          <button disabled={busy} style={{padding:14,border:0,borderRadius:12,cursor:'pointer'}}>{busy?'در حال پردازش…':mode==='register'?'ساخت حساب امن':'ورود به حساب'}</button>
        </form>
        {(notice||error)&&<p role={error?'alert':'status'} style={{marginTop:14,color:error?'#ff8d8d':'#7ee2a8'}}>{error||notice}</p>}
        <p style={{marginTop:18,color:'#707b89',fontSize:13}}>توکن اختصاصی ۲۵۰ رقمی فقط به‌صورت هش در پایگاه داده ذخیره می‌شود. رمز عبور نیز با scrypt هش می‌شود؛ نشست ورود به‌صورت توکن تصادفی مستقل و HttpOnly نگهداری می‌شود.</p>
      </>}
    </section>
  </main>;
}
