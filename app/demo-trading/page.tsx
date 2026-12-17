'use client';
import React,{useCallback,useEffect,useMemo,useState} from 'react';
type Trade={id:string;symbol:string;side:'LONG'|'SHORT';state:string;entryPrice:number;quantity:number;remainingQuantity:number;leverage:number;initialMargin:number;entryFee:number;exitFees:number;realizedPnl:number;stopLoss:number|null;takeProfit:number|null;openedAt:string};
type Account={balance:number};
const usd=(n:number)=>new Intl.NumberFormat('en-US',{style:'currency',currency:'USD',maximumFractionDigits:2}).format(Number.isFinite(n)?n:0);
const panel:React.CSSProperties={background:'#101a19',border:'1px solid #263b35',borderRadius:16,padding:18};
const field:React.CSSProperties={display:'block',width:'100%',marginTop:7,padding:11,borderRadius:9,border:'1px solid #2a4038',background:'#080f0e',color:'#eaf3ef',fontSize:14};
const button:React.CSSProperties={border:'1px solid #36554a',background:'#142820',color:'#baf2ce',padding:'10px 14px',borderRadius:9,fontWeight:700,cursor:'pointer'};
const label:React.CSSProperties={fontSize:11,color:'#a9b9b1'};
export default function DemoTradingPage(){
 const [trades,setTrades]=useState<Trade[]>([]),[account,setAccount]=useState<Account|null>(null),[prices,setPrices]=useState<Record<string,number>>({}),[priceTime,setPriceTime]=useState('');
 const [symbol,setSymbol]=useState('BTCUSDT'),[side,setSide]=useState<'LONG'|'SHORT'>('LONG');
 const [entryPrice,setEntryPrice]=useState(''),[quantity,setQuantity]=useState(''),[leverage,setLeverage]=useState('3'),[riskPercent,setRiskPercent]=useState('1');
 const [stopLoss,setStopLoss]=useState(''),[takeProfit,setTakeProfit]=useState('');
 const [exitPrices,setExitPrices]=useState<Record<string,string>>({}),[closeQuantities,setCloseQuantities]=useState<Record<string,string>>({});
 const [loading,setLoading]=useState(true),[busy,setBusy]=useState(''),[error,setError]=useState(''),[message,setMessage]=useState('');
 const load=useCallback(async()=>{
  setLoading(true);setError('');
  try{
   const [tr,ac]=await Promise.all([fetch('/api/demo-trades',{cache:'no-store'}),fetch('/api/demo-account',{cache:'no-store'})]);
   const tj=await tr.json(),aj=await ac.json();
   if(!tr.ok||!tj.ok)throw new Error(tj.error||'دریافت معاملات دمو ناموفق بود');
   if(!ac.ok||!aj.ok)throw new Error(aj.error||'دریافت کیف پول دمو ناموفق بود');
   setTrades(tj.trades||[]);setAccount(aj.account||null);
  }catch(e){setError(e instanceof Error?e.message:'خطای ارتباط با سرور')}
  finally{setLoading(false)}
 },[]);
 useEffect(()=>{void load()},[load]);
 const refreshMarket=useCallback(async()=>{
  const symbols=[...new Set(trades.filter(t=>t.state==='OPEN').map(t=>t.symbol))];
  if(!symbols.length)return;
  try{
   const r=await fetch('/api/demo-market?symbols='+encodeURIComponent(symbols.slice(0,10).join(',')),{cache:'no-store'});
   const j=await r.json();
   if(r.ok&&j.ok){
    const next:Record<string,number>={};
    for(const item of j.prices||[])if(item.status==='LIVE'&&Number(item.price)>0)next[item.symbol]=Number(item.price);
    setPrices(old=>({...old,...next}));setPriceTime(j.fetchedAt||'');
   }
  }catch{/* Keep the last known quote visible; never replace it with a fake price. */}
 },[trades]);
 useEffect(()=>{
  let active=true;
  const tick=async()=>{
   try{
    const r=await fetch('/api/demo-trades/monitor',{method:'POST',cache:'no-store'});
    const j=await r.json();
    if(active&&r.ok&&j.ok&&Array.isArray(j.triggered)&&j.triggered.length){
     setMessage('حدضرر/حدسود خودکار فعال شد و تسویه دمو ثبت شد.');
     await load();
    }
   }catch{/* Monitor retries on the next interval. */}
   if(active)await refreshMarket();
  };
  void tick();
  const timer=window.setInterval(()=>{void tick()},5000);
  return()=>{active=false;window.clearInterval(timer)};
 },[refreshMarket,load]);
 const preview=useMemo(()=>{
  const p=Number(entryPrice),requested=Number(quantity),lev=Number(leverage),sl=Number(stopLoss);
  if(!(p>0&&lev>0))return null;
  const riskBudget=(account?.balance||0)*Number(riskPercent)/100;
  const riskPerUnit=sl>0?Math.abs(p-sl)+p*.0005+sl*.0005:0;
  const q=requested>0?requested:(riskPerUnit>0&&account?.balance?Math.min(riskBudget/riskPerUnit,account.balance/(p/lev+p*.0005),10000/p):0);
  if(!(q>0))return null;
  const notional=p*q,margin=notional/lev,fee=notional*.0005,risk=sl>0?Math.abs(p-sl)*q+fee+sl*q*.0005:null;
  return {quantity:q,autoSized:!(requested>0),notional,margin,fee,required:margin+fee,risk};
 },[entryPrice,quantity,leverage,stopLoss,riskPercent,account]);
 async function openTrade(e:React.FormEvent){
  e.preventDefault();setBusy('open');setError('');setMessage('');
  try{
   const r=await fetch('/api/demo-trades',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({symbol,side,entryPrice:Number(entryPrice),quantity:quantity.trim()?Number(quantity):null,leverage:Number(leverage),riskPercent:Number(riskPercent),stopLoss:stopLoss||null,takeProfit:takeProfit||null})});
   const j=await r.json();if(!r.ok||!j.ok)throw new Error(j.error||'بازکردن معامله ناموفق بود');
   setMessage(`معامله دمو ثبت شد. حجم نهایی: ${j.trade?.quantity ?? '—'} ${j.trade?.autoSized?'(محاسبه خودکار DRO)':'(حجم دستی)'}. قیمت ورود دستی است.`);
   setEntryPrice('');setQuantity('');setStopLoss('');setTakeProfit('');await load();
  }catch(e){setError(e instanceof Error?e.message:'خطا در بازکردن معامله')}
  finally{setBusy('')}
 }
 async function closeTrade(t:Trade){
  const price=Number(exitPrices[t.id]);
  if(!(price>0)){setError('برای بستن معامله، قیمت خروج معتبر وارد کن.');return}
  setBusy(t.id);setError('');setMessage('');
  try{
   const r=await fetch('/api/demo-trades/'+t.id,{method:'PATCH',headers:{'Content-Type':'application/json'},body:JSON.stringify({exitPrice:price,quantity:closeQuantities[t.id]||null,idempotencyKey:crypto.randomUUID()})});
   const j=await r.json();if(!r.ok||!j.ok)throw new Error(j.error||'بستن معامله ناموفق بود');
   setMessage('تسویه ثبت شد. PnL این بخش: '+usd(Number(j.settlement?.realizedPnl||0))+' · کارمزد خروج: '+usd(Number(j.settlement?.exitFee||0)));
   await load();
  }catch(e){setError(e instanceof Error?e.message:'خطا در بستن معامله')}
  finally{setBusy('')}
 }
 return <main dir="rtl" style={{minHeight:'100vh',background:'radial-gradient(ellipse at 80% 0%,#18372b 0,#0a1214 42%,#080d10 100%)',color:'#eaf3ef',fontFamily:'Tahoma,Arial,sans-serif',padding:'24px clamp(14px,4vw,48px) 60px'}}>
 <style jsx global>{'body{margin:0;background:#080d10}*{box-sizing:border-box}input,select,button{font-family:inherit}'}</style>
 <div style={{maxWidth:1120,margin:'0 auto'}}>
  <header style={{display:'flex',justifyContent:'space-between',gap:12,alignItems:'center',flexWrap:'wrap',marginBottom:22}}>
   <div><a href="/" style={{fontSize:12,color:'#a7c7b5',textDecoration:'none'}}>← داشبورد DRO</a><h1 style={{fontSize:'clamp(28px,5vw,40px)',margin:'12px 0 5px'}}>میز معاملات دمو</h1><p style={{margin:0,color:'#91a59b',fontSize:13}}>معاملات Futures آزمایشی · کیف پول مستقل · دفتر کل</p></div>
   <div style={{display:'flex',gap:8,flexWrap:'wrap'}}><a href="/wallet" style={{...button,textDecoration:'none'}}>کیف پول</a><a href="/trading-history" style={{...button,textDecoration:'none'}}>عملکرد</a><button style={button} disabled={loading} onClick={()=>void load()}>{loading?'در حال دریافت…':'↻ بروزرسانی'}</button></div>
  </header>
  {error&&<div role="alert" style={{...panel,borderColor:'#704141',color:'#ffc0c0',marginBottom:14}}>{error}</div>}
  {message&&<div role="status" style={{...panel,borderColor:'#315b46',color:'#baf2ce',marginBottom:14}}>{message}</div>}
  <section style={{...panel,background:'linear-gradient(125deg,#18372a,#13221f 70%)',borderColor:'#345b47',marginBottom:15,display:'flex',justifyContent:'space-between',gap:14,flexWrap:'wrap',alignItems:'center'}}>
   <div><div style={{fontSize:12,color:'#acd0ba'}}>موجودی آزاد دمو</div><div style={{fontSize:'clamp(34px,6vw,48px)',fontWeight:900,direction:'ltr',textAlign:'right',marginTop:7}}>{account?usd(account.balance):'—'}</div><div style={{fontSize:11,color:'#93ab9e',marginTop:6}}>مارجین معاملات باز از موجودی آزاد کسر شده است.</div></div>
   <div><small style={{color:'#9ab3a5'}}>معاملات باز</small><b style={{display:'block',fontSize:22,marginTop:6}}>{trades.filter(t=>t.state==='OPEN').length}</b></div>
  </section>
  <section style={{...panel,marginBottom:15}}>
   <h2 style={{fontSize:19,margin:'0 0 5px'}}>بازکردن معامله آزمایشی</h2><p style={{fontSize:11,color:'#91a59b',lineHeight:1.8,margin:'0 0 16px'}}>قیمت ورود دستی است و قیمت زنده بازار محسوب نمی‌شود. کارمزد شبیه‌سازی ورود ۰٫۰۵٪ است.</p>
   <form onSubmit={openTrade}>
    <div style={{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(145px,1fr))',gap:12}}>
     <label style={label}>نماد<input value={symbol} onChange={e=>setSymbol(e.target.value.toUpperCase())} style={field} required maxLength={30}/></label>
     <label style={label}>جهت<select value={side} onChange={e=>setSide(e.target.value as 'LONG'|'SHORT')} style={field}><option value="LONG">LONG · خرید</option><option value="SHORT">SHORT · فروش</option></select></label>
     <label style={label}>قیمت ورود (USD)<input type="number" min="0" step="any" value={entryPrice} onChange={e=>setEntryPrice(e.target.value)} style={field} required/></label>
     <label style={label}>حجم (خالی = محاسبه خودکار)<input type="number" min="0" step="any" value={quantity} onChange={e=>setQuantity(e.target.value)} style={field} placeholder="خالی بگذار تا DRO محاسبه کند"/></label>
     <label style={label}>ریسک مجاز حساب (%)<input type="number" min="0.1" max="2" step="0.1" value={riskPercent} onChange={e=>setRiskPercent(e.target.value)} style={field} required/></label>
     <label style={label}>اهرم (حداکثر ۲۰×)<select value={leverage} onChange={e=>setLeverage(e.target.value)} style={field}>{[1,2,3,5,10,15,20].map(v=><option key={v} value={v}>{v}×</option>)}</select></label>
     <label style={label}>حدضرر الزامی<input type="number" min="0" step="any" value={stopLoss} onChange={e=>setStopLoss(e.target.value)} style={field} placeholder="قیمت" required/></label>
     <label style={label}>حدسود اختیاری<input type="number" min="0" step="any" value={takeProfit} onChange={e=>setTakeProfit(e.target.value)} style={field} placeholder="قیمت"/></label>
    </div>
    {preview&&<div style={{display:'flex',gap:18,flexWrap:'wrap',padding:13,marginTop:14,borderRadius:10,background:'#0a1411',fontSize:12}}><span>حجم محاسبه‌شده: <b dir="ltr">{preview.quantity}</b> {preview.autoSized?'· خودکار':''}</span><span>ارزش معامله: <b dir="ltr">{usd(preview.notional)}</b></span><span>مارجین: <b dir="ltr">{usd(preview.margin)}</b></span><span>کارمزد ورود: <b dir="ltr">{usd(preview.fee)}</b></span><span>نیاز موجودی: <b dir="ltr">{usd(preview.required)}</b></span><span>زیان تا حدضرر + کارمزد: <b dir="ltr">{preview.risk===null?'—':usd(preview.risk)}</b></span><span>سقف ریسک: <b>{riskPercent}% موجودی آزاد</b></span></div>}
    <div style={{display:'flex',gap:10,alignItems:'center',flexWrap:'wrap',marginTop:15}}><button type="submit" disabled={busy==='open'} style={{...button,background:'#1c4934',padding:'12px 18px'}}>{busy==='open'?'در حال ثبت…':side==='LONG'?'بازکردن LONG':'بازکردن SHORT'}</button><span style={{fontSize:10,color:'#81958b'}}>فقط حساب دمو · بدون ارسال سفارش به صرافی</span></div>
   </form>
  </section>
  <section style={panel}>
   <div style={{display:'flex',justifyContent:'space-between',gap:10,alignItems:'center',flexWrap:'wrap',marginBottom:14}}><div><h2 style={{fontSize:19,margin:0}}>معاملات دمو</h2><p style={{fontSize:11,color:'#91a59b',margin:'5px 0 0'}}>برای بستن کامل یا جزئی، قیمت خروج را وارد کن.</p></div><span style={{fontSize:11,color:'#91a59b'}}>آخرین ۱۰۰ معامله</span></div>
   {loading?<p style={{color:'#91a59b'}}>در حال دریافت معاملات…</p>:trades.length===0?<p style={{fontSize:12,color:'#91a59b'}}>هنوز معامله‌ای ثبت نشده است.</p>:<div style={{display:'grid',gap:12}}>
    {trades.map(t=><article key={t.id} style={{padding:15,borderRadius:13,border:'1px solid #2a4038',background:'#0b1413'}}>
     <div style={{display:'flex',justifyContent:'space-between',gap:10,flexWrap:'wrap',alignItems:'center'}}><div><b style={{fontSize:16}}>{t.symbol}</b><span style={{marginRight:9,fontSize:11,color:t.side==='LONG'?'#a9edc2':'#ffb4a8'}}>{t.side}</span><span style={{marginRight:9,fontSize:10,color:'#91a59b'}}>{t.leverage}×</span></div><b style={{fontSize:11,color:t.state==='OPEN'?'#baf2ce':'#91a59b'}}>{t.state==='OPEN'?'باز':'بسته'}</b></div>
     <div style={{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(125px,1fr))',gap:10,marginTop:12,fontSize:11}}>
      <div><span style={{color:'#91a59b'}}>ورود</span><b style={{display:'block',direction:'ltr',textAlign:'right',marginTop:4}}>{t.entryPrice}</b></div>
      <div><span style={{color:'#91a59b'}}>قیمت زنده</span><b style={{display:'block',direction:'ltr',textAlign:'right',marginTop:4}}>{prices[t.symbol]?prices[t.symbol]:'دریافت نشده'}</b></div>
      <div><span style={{color:'#91a59b'}}>PnL شناور تقریبی</span><b style={{display:'block',direction:'ltr',textAlign:'right',marginTop:4,color:prices[t.symbol]&&((prices[t.symbol]-t.entryPrice)*(t.side==='LONG'?1:-1))>=0?'#a9edc2':'#ffb4a8'}}>{prices[t.symbol]?usd((prices[t.symbol]-t.entryPrice)*t.remainingQuantity*(t.side==='LONG'?1:-1)):'—'}</b></div>
      <div><span style={{color:'#91a59b'}}>حجم باقی‌مانده</span><b style={{display:'block',direction:'ltr',textAlign:'right',marginTop:4}}>{t.remainingQuantity}</b></div>
      <div><span style={{color:'#91a59b'}}>مارجین اولیه</span><b style={{display:'block',direction:'ltr',textAlign:'right',marginTop:4}}>{usd(t.initialMargin)}</b></div>
      <div><span style={{color:'#91a59b'}}>PnL تحقق‌یافته</span><b style={{display:'block',direction:'ltr',textAlign:'right',marginTop:4,color:t.realizedPnl>=0?'#a9edc2':'#ffb4a8'}}>{usd(t.realizedPnl)}</b></div>
      <div><span style={{color:'#91a59b'}}>کارمزدها</span><b style={{display:'block',direction:'ltr',textAlign:'right',marginTop:4}}>{usd(t.entryFee+t.exitFees)}</b></div>
      <div><span style={{color:'#91a59b'}}>حدضرر / حدسود</span><b style={{display:'block',direction:'ltr',textAlign:'right',marginTop:4}}>{t.stopLoss??'—'} / {t.takeProfit??'—'}</b></div>
     </div>
     {t.state==='OPEN'&&<div style={{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(150px,1fr))',gap:10,marginTop:14,paddingTop:13,borderTop:'1px solid #243b33'}}>
      <label style={label}>قیمت خروج<input type="number" min="0" step="any" value={exitPrices[t.id]||''} onChange={e=>setExitPrices(old=>({...old,[t.id]:e.target.value}))} style={field} placeholder="قیمت دستی"/></label>
      <label style={label}>حجم بستن (خالی = کل)<input type="number" min="0" step="any" value={closeQuantities[t.id]||''} onChange={e=>setCloseQuantities(old=>({...old,[t.id]:e.target.value}))} style={field} placeholder={String(t.remainingQuantity)}/></label>
      <div style={{display:'flex',alignItems:'end'}}><button onClick={()=>void closeTrade(t)} disabled={busy===t.id} style={{...button,width:'100%',background:'#3b2825',borderColor:'#69443d',color:'#ffd0c7'}}>{busy===t.id?'در حال تسویه…':'ثبت بستن معامله'}</button></div>
     </div>}
     <div style={{fontSize:10,color:'#71877c',marginTop:10}}>منبع قیمت: دستی · {new Date(t.openedAt).toLocaleString('fa-IR')}</div>
    </article>)}
   </div>}
  </section>
  <p style={{fontSize:11,color:'#71877c',lineHeight:1.9,marginTop:14}}>قیمت زنده از تیکر عمومی Binance USDT-M Futures دریافت می‌شود{priceTime ? ' · آخرین دریافت: '+new Date(priceTime).toLocaleTimeString('fa-IR') : ''}. پایش حدضرر/حدسود هر ۵ ثانیه و فقط تا وقتی این صفحه باز است انجام می‌شود. اجرای واقعی صرافی، اسلیپیج، فاندینگ و لیکوییدیشن در این شبیه‌سازی وجود ندارد؛ قیمت تیکر تضمین قیمت خروج نیست.</p>
 </div></main>
}
