'use client';
import React,{useCallback,useEffect,useState} from 'react';

type DemoAccount={currency:string;balance:number;totalFunded:number;nextFundingAt:string;weeklyFunding:number;mode:string};
type Exchange={id:string;name:string;environment:string;account_type:string;connected:boolean;last_sync?:string};
type Payload={ok:boolean;account?:DemoAccount;ledger?:any[];exchanges?:Exchange[];error?:string};
const usd=(n:number)=>new Intl.NumberFormat('en-US',{style:'currency',currency:'USD',maximumFractionDigits:2}).format(Number.isFinite(n)?n:0);
const panel:React.CSSProperties={background:'#101a19',border:'1px solid #263b35',borderRadius:18,padding:20};
const btn:React.CSSProperties={display:'inline-flex',alignItems:'center',gap:7,padding:'10px 14px',borderRadius:10,border:'1px solid #36554a',background:'#142820',color:'#baf2ce',textDecoration:'none',fontWeight:700,fontSize:13};
export default function WalletPage(){
 const [demo,setDemo]=useState<DemoAccount|null>(null),[ledger,setLedger]=useState<any[]>([]),[exchanges,setExchanges]=useState<Exchange[]>([]),[balances,setBalances]=useState<Record<string,any>>({}),[loading,setLoading]=useState(true),[error,setError]=useState(''),[busy,setBusy]=useState('');
 const load=useCallback(async()=>{
  setLoading(true);setError('');
  try{
   const [d,x]=await Promise.all([fetch('/api/demo-account',{cache:'no-store'}),fetch('/api/exchanges',{cache:'no-store'})]);
   const dj=await d.json() as Payload,xj=await x.json() as Payload;
   if(!d.ok||!dj.ok||!dj.account)throw new Error(dj.error||'بارگذاری کیف پول دمو ناموفق بود.');
   setDemo(dj.account);setLedger(dj.ledger||[]);
   if(!x.ok||!xj.ok)throw new Error(xj.error||'دریافت فهرست صرافی‌ها ناموفق بود.');
   const list=xj.exchanges||[];setExchanges(list);
   const entries=await Promise.all(list.map(async ex=>{
    try{const r=await fetch('/api/exchanges/'+ex.id+'?op=balance',{cache:'no-store'});const j=await r.json();return [ex.id,j.ok?j.balance:{error:j.error||'Balance unavailable'}] as const}
    catch{return [ex.id,{error:'اتصال دریافت موجودی ناموفق بود.'}] as const}
   }));
   setBalances(Object.fromEntries(entries));
  }catch(e){setError(e instanceof Error?e.message:'خطای ارتباط با سرور')}
  finally{setLoading(false)}
 },[]);
 useEffect(()=>{void load()},[load]);
 const readBalance=(value:any):string=>{
  if(value==null)return 'داده موجودی دریافت نشد';
  if(value.error)return value.error;
  if(typeof value==='number'||typeof value==='string')return String(value);
  if(Array.isArray(value))return value.slice(0,8).map((x:any)=>typeof x==='object'?Object.entries(x).map(([k,v])=>k+': '+String(v)).join(' · '):String(x)).join('\n');
  return Object.entries(value).slice(0,12).map(([k,v])=>k+': '+(typeof v==='object'?JSON.stringify(v):String(v))).join('\n');
 };
 return <main className="droWalletPage" dir="rtl" style={{minHeight:'100vh',background:'radial-gradient(ellipse at 80% 0%,#18372b 0,#0a1214 42%,#080d10 100%)',color:'#eaf3ef',fontFamily:'Tahoma,Arial,sans-serif',padding:'24px clamp(14px,4vw,48px) 60px'}}>
 <style jsx global>{'body{margin:0;background:#080d10}*{box-sizing:border-box}a{color:inherit}'}</style>
 <div style={{maxWidth:1120,margin:'0 auto'}}>
  <header style={{display:'flex',justifyContent:'space-between',alignItems:'center',gap:14,flexWrap:'wrap',marginBottom:24}}>
   <div><a href="/" style={{color:'#a7c7b5',fontSize:12,textDecoration:'none'}}>← داشبورد DRO</a><h1 style={{fontSize:'clamp(28px,5vw,40px)',margin:'12px 0 5px'}}>کیف پول DRO</h1><p style={{margin:0,color:'#91a59b',fontSize:13}}>مرکز دارایی‌ها، موجودی دمو، حساب‌های صرافی و گردش حساب</p></div>
   <div style={{display:'flex',gap:8,flexWrap:'wrap'}}><a href="/trading-history" style={btn}>عملکرد معاملات</a><a href="/demo-account" style={btn}>حساب دمو</a><a href="/settings" style={btn}>تنظیمات</a><button onClick={()=>void load()} disabled={loading} style={{...btn,cursor:'pointer'}}>{loading?'در حال بروزرسانی…':'↻ بروزرسانی'}</button></div>
  </header>
  {error&&<div role="alert" style={{...panel,borderColor:'#704141',color:'#ffc0c0',marginBottom:16}}>{error}</div>}
  <section style={{...panel,background:'linear-gradient(125deg,#18372a,#13221f 70%)',borderColor:'#345b47',marginBottom:16}}>
   <div style={{display:'flex',justifyContent:'space-between',gap:14,flexWrap:'wrap',alignItems:'center'}}>
    <div><div style={{fontSize:13,color:'#acd0ba'}}>موجودی حساب آزمایشی</div><div style={{fontSize:'clamp(38px,7vw,58px)',fontWeight:900,direction:'ltr',textAlign:'right',marginTop:8}}>{demo?usd(demo.balance):'—'}</div><div style={{fontSize:12,color:'#93ab9e',marginTop:8}}>سرمایه مجازی؛ قابل برداشت نیست و با دارایی واقعی جمع نمی‌شود.</div></div>
    <div style={{textAlign:'left'}}><div style={{fontSize:12,color:'#a8c4b5'}}>شارژ هفتگی تجمعی</div><b style={{fontSize:25,color:'#baf2ce',direction:'ltr',display:'block',marginTop:6}}>{usd(demo?.weeklyFunding||1000)}</b><span style={{fontSize:11,color:'#91a59b'}}>هر ۷ روز · بدون ریست موجودی</span></div>
   </div>
   <div style={{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(170px,1fr))',gap:12,marginTop:22}}>
    <div><small style={{color:'#9ab3a5'}}>کل شارژ دمو</small><b style={{display:'block',marginTop:5,direction:'ltr',textAlign:'right'}}>{demo?usd(demo.totalFunded):'—'}</b></div>
    <div><small style={{color:'#9ab3a5'}}>تعداد رویدادهای دفتر کل</small><b style={{display:'block',marginTop:5}}>{ledger.length}</b></div>
    <div><small style={{color:'#9ab3a5'}}>حساب‌های صرافی متصل</small><b style={{display:'block',marginTop:5}}>{exchanges.length}</b></div>
   </div>
  </section>
  <div style={{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(260px,1fr))',gap:14,marginBottom:16}}>
   <section style={panel}><div style={{fontSize:12,color:'#92a69c'}}>تفکیک حساب‌ها</div><h2 style={{fontSize:19,margin:'8px 0'}}>حساب آزمایشی</h2><p style={{fontSize:12,color:'#9aada4',lineHeight:1.9}}>موجودی و شارژهای دمو در پایگاه داده و دفتر کل مجزا ثبت می‌شوند. تا زمان اتصال رسمی PnL معاملات Paper، سود و زیان معاملات در این عدد لحاظ نمی‌شود.</p><a href="/demo-account" style={btn}>مشاهده جزئیات دمو ←</a></section>
   <section style={panel}><div style={{fontSize:12,color:'#92a69c'}}>حساب واقعی صرافی</div><h2 style={{fontSize:19,margin:'8px 0'}}>اتصال فقط برای مشاهده</h2><p style={{fontSize:12,color:'#9aada4',lineHeight:1.9}}>موجودی صرافی‌ها از API متصل‌شده خوانده می‌شود. این صفحه انتقال، واریز یا برداشت انجام نمی‌دهد و موجودی صرافی را با دمو ادغام نمی‌کند.</p><a href="/settings" style={btn}>مدیریت اتصال صرافی ←</a></section>
  </div>
  <section style={panel}>
   <div style={{display:'flex',justifyContent:'space-between',alignItems:'center',gap:12,flexWrap:'wrap',marginBottom:14}}><div><h2 style={{fontSize:19,margin:0}}>حساب‌های متصل</h2><p style={{fontSize:12,color:'#91a59b',margin:'6px 0 0'}}>موجودی هر صرافی جداگانه و با واحد اصلی خودش نمایش داده می‌شود.</p></div><span style={{fontSize:11,color:'#a6c5b4'}}>{exchanges.length} اتصال</span></div>
   {exchanges.length===0?<div style={{padding:18,border:'1px dashed #385047',borderRadius:12,color:'#9aada4',fontSize:13}}>هنوز صرافی‌ای متصل نشده است. برای اتصال امن، از تنظیمات وارد Exchange Manager شو.</div>:<div style={{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(260px,1fr))',gap:12}}>{exchanges.map(ex=><article key={ex.id} style={{padding:15,borderRadius:13,border:'1px solid #2a4038',background:'#0b1413'}}>
    <div style={{display:'flex',justifyContent:'space-between',gap:8,alignItems:'center'}}><b>{ex.name.toUpperCase()}</b><span style={{fontSize:10,color:ex.connected?'#a9edc2':'#ffc17d'}}>{ex.connected?'● متصل':'○ قطع اتصال'}</span></div>
    <div style={{fontSize:11,color:'#91a59b',marginTop:5}}>{ex.environment} · {ex.account_type}</div>
    <pre style={{whiteSpace:'pre-wrap',overflowWrap:'anywhere',fontSize:11,lineHeight:1.8,color:'#c6d6cf',background:'#080f0e',padding:10,borderRadius:9,minHeight:65}}>{loading?'در حال دریافت…':readBalance(balances[ex.id])}</pre>
    <div style={{display:'flex',gap:8,flexWrap:'wrap'}}><button onClick={async()=>{setBusy(ex.id);try{const r=await fetch('/api/exchanges/'+ex.id+'?op=positions',{cache:'no-store'});const j=await r.json();setBalances(old=>({...old,[ex.id]:{...old[ex.id],positions:j.positions||j.error||j}}))}finally{setBusy('')}}} style={{...btn,cursor:'pointer'}}>{busy===ex.id?'در حال دریافت…':'نمایش موقعیت‌ها'}</button><a href="/settings" style={btn}>مدیریت</a></div>
   </article>)}</div>}
  </section>
  <section style={{...panel,marginTop:16}}>
   <h2 style={{fontSize:19,margin:'0 0 12px'}}>آخرین رویدادهای کیف پول دمو</h2>
   {ledger.length===0?<p style={{fontSize:12,color:'#91a59b'}}>رویدادی ثبت نشده است.</p>:<div style={{overflowX:'auto'}}><table style={{width:'100%',minWidth:520,borderCollapse:'collapse',fontSize:12}}><thead><tr style={{color:'#91a59b',textAlign:'right'}}>{['رویداد','شرح','مبلغ','مانده پس از رویداد'].map(x=><th key={x} style={{padding:10,borderBottom:'1px solid #2b4038'}}>{x}</th>)}</tr></thead><tbody>{ledger.slice(0,12).map((row:any)=><tr key={row.id}><td style={{padding:10,borderBottom:'1px solid #20312c'}}>{row.type==='WEEKLY_FUNDING'?'شارژ هفتگی':row.type}</td><td style={{padding:10,borderBottom:'1px solid #20312c',color:'#a6b8af'}}>{row.description}</td><td style={{padding:10,borderBottom:'1px solid #20312c',direction:'ltr',textAlign:'right',color:'#a9edc2'}}>{usd(Number(row.amount))}</td><td style={{padding:10,borderBottom:'1px solid #20312c',direction:'ltr',textAlign:'right'}}>{usd(Number(row.balanceAfter))}</td></tr>)}</tbody></table></div>}
  </section>
  <p style={{fontSize:11,color:'#71877c',lineHeight:1.9,marginTop:15}}>امنیت: هیچ کلید API در این صفحه نمایش داده نمی‌شود. برای حساب واقعی فقط کلیدهای با مجوز خواندن را ترجیح بده و مجوز برداشت را فعال نکن. اطلاعات موجودی صرافی وابسته به دسترسی API و پاسخ همان صرافی است.</p>
 </div></main>
}
