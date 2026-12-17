'use client';
import React,{useCallback,useEffect,useMemo,useState} from 'react';
import MarketChart from '@/app/components/MarketChart';

type MarketType='FUTURES'|'SPOT';
type Quote={symbol:string;baseAsset:string;price:number;change24h:number;quoteVolume:number;high24h:number;low24h:number;trades:number;marketType:string;source:string;quality:string};
type SignalSnapshot={dataValid:boolean;fetchedAt?:string;signal?:{signal:'LONG'|'SHORT'|'NEUTRAL'|'NO TRADE';score:number;confidence:number;entry:number|null;stopLoss:number|null;takeProfits:number[];riskReward:number|null;regime:string;invalidation:string;evidence:string[];conflicts:string[];dataFresh:boolean};forecast?:{bias:string;horizon:string;confidence:number;expectedLow:number|null;expectedHigh:number|null;evidence:string[];risks:string[];invalidation:string};warnings?:string[];error?:string};
const money=(n:number)=>Number.isFinite(n)?new Intl.NumberFormat('en-US',{maximumFractionDigits:n>=100?2:n>=1?4:8}).format(n):'—';
const usd=(n:number)=>new Intl.NumberFormat('en-US',{style:'currency',currency:'USD',maximumFractionDigits:2}).format(Number.isFinite(n)?n:0);
const intervals=['1m','3m','5m','15m','30m','1h','2h','4h','6h','12h','1d','3d','1w','1M'];
const panel:React.CSSProperties={background:'#0c1513',border:'1px solid #263b35',borderRadius:15,padding:14};
const field:React.CSSProperties={width:'100%',padding:'11px 12px',borderRadius:9,border:'1px solid #2a4038',background:'#080f0e',color:'#eaf3ef',fontSize:13};
export default function TradingLabClient(){
 const [marketType,setMarketType]=useState<MarketType>('FUTURES'),[quotes,setQuotes]=useState<Quote[]>([]),[symbol,setSymbol]=useState('BTCUSDT'),[interval,setInterval]=useState('15m'),[search,setSearch]=useState(''),[sort,setSort]=useState<'volume'|'change'|'price'>('volume'),[loading,setLoading]=useState(true),[error,setError]=useState(''),[updatedAt,setUpdatedAt]=useState(''),[side,setSide]=useState<'LONG'|'SHORT'>('LONG'),[quantity,setQuantity]=useState(''),[leverage,setLeverage]=useState('3'),[riskPercent,setRiskPercent]=useState('1'),[stopLoss,setStopLoss]=useState(''),[takeProfit,setTakeProfit]=useState(''),[busy,setBusy]=useState(false),[message,setMessage]=useState('');
 const [signalSnapshot,setSignalSnapshot]=useState<SignalSnapshot|null>(null),[signalLoading,setSignalLoading]=useState(false),[signalError,setSignalError]=useState('');
 const load=useCallback(async()=>{try{const r=await fetch('/api/market-universe?market='+marketType.toLowerCase()+'&limit=200',{cache:'no-store'});const d=await r.json();if(!r.ok||!d.ok)throw new Error(d.error||'دریافت بازار ناموفق بود');const rows=(d.markets||[]) as Quote[];setQuotes(rows);setUpdatedAt(d.fetchedAt||new Date().toISOString());setError('');if(!rows.some(x=>x.symbol===symbol))setSymbol(rows[0]?.symbol||'BTCUSDT')}catch(e){setError(e instanceof Error?e.message:'اتصال بازار ناموفق بود')}finally{setLoading(false)}},[marketType,symbol]);
 useEffect(()=>{void load();const timer=window.setInterval(()=>void load(),15000);return()=>window.clearInterval(timer)},[load]);
 useEffect(()=>{if(marketType!=='FUTURES'){setSignalSnapshot(null);setSignalError('تحلیل سیگنال این پنل فقط برای داده‌های Futures است.');return}let active=true,inFlight=false;const controller=new AbortController();const refresh=async()=>{if(inFlight||!active)return;inFlight=true;setSignalLoading(true);try{const r=await fetch(`/api/signal?symbol=${encodeURIComponent(symbol)}&interval=${encodeURIComponent(interval)}&limit=200`,{cache:'no-store',signal:controller.signal});const d=await r.json();if(!r.ok&&!d.signal)throw new Error(d.error||'تحلیل بازار در دسترس نیست');if(active){setSignalSnapshot(d as SignalSnapshot);setSignalError('')}}catch(e:unknown){if(active&&!(e instanceof Error&&e.name==='AbortError'))setSignalError(e instanceof Error?e.message:'خطای تحلیل بازار')}finally{inFlight=false;if(active)setSignalLoading(false)}};void refresh();const timer=window.setInterval(()=>void refresh(),30000);return()=>{active=false;window.clearInterval(timer);controller.abort()}},[marketType,symbol,interval]);
 const selected=quotes.find(x=>x.symbol===symbol)||null;
 const visible=useMemo(()=>quotes.filter(x=>x.symbol.toLowerCase().includes(search.trim().toLowerCase())||x.baseAsset.toLowerCase().includes(search.trim().toLowerCase())).sort((a,b)=>sort==='change'?b.change24h-a.change24h:sort==='price'?b.price-a.price:b.quoteVolume-a.quoteVolume),[quotes,search,sort]);
 const preview=useMemo(()=>{const q=Number(quantity),p=selected?.price||0,lev=Number(leverage);if(!(q>0&&p>0&&lev>0))return null;const notional=q*p,margin=notional/lev,fee=notional*.0005,sl=Number(stopLoss),risk=sl>0?Math.abs(p-sl)*q+fee+sl*q*.0005:null;return{notional,margin,fee,required:margin+fee,risk}},[quantity,selected,leverage,stopLoss]);
 async function openPaper(e:React.FormEvent){e.preventDefault();if(marketType!=='FUTURES'||!selected)return;setBusy(true);setError('');setMessage('');try{const r=await fetch('/api/demo-trades',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({symbol,side,entryPrice:selected.price,quantity:quantity.trim()?Number(quantity):null,leverage:Number(leverage),riskPercent:Number(riskPercent),stopLoss:stopLoss||null,takeProfit:takeProfit||null})});const d=await r.json();if(!r.ok||!d.ok)throw new Error(d.error||'ثبت معامله دمو ناموفق بود');setMessage(`معامله آزمایشی ثبت شد. حجم نهایی: ${d.trade?.quantity ?? '—'} ${d.trade?.autoSized?'(محاسبه خودکار DRO)':'(حجم دستی)'}. وضعیت و کارمزد را در میز معاملات بررسی کن.`);setQuantity('');setStopLoss('');setTakeProfit('')}catch(e){setError(e instanceof Error?e.message:'خطای ثبت معامله')}finally{setBusy(false)}}
 const stamp=updatedAt?new Date(updatedAt).toLocaleTimeString('fa-IR'):'—';
 return <main dir="rtl" style={{minHeight:'100vh',background:'radial-gradient(ellipse at 82% 0%,#173b2b 0,#091210 42%,#070c0f 100%)',color:'#eaf3ef',fontFamily:'Tahoma,Arial,sans-serif',padding:'20px clamp(10px,3vw,34px) 55px'}}>
 <style jsx global>{`body{margin:0;background:#070c0f}*{box-sizing:border-box}input,select,button{font-family:inherit}button{cursor:pointer}a{color:inherit}`}</style>
 <div style={{maxWidth:1500,margin:'0 auto'}}>
  <header style={{display:'flex',justifyContent:'space-between',alignItems:'center',gap:12,flexWrap:'wrap',marginBottom:18}}>
   <div><a href="/" style={{fontSize:12,color:'#9bb8a8',textDecoration:'none'}}>← داشبورد DRO</a><h1 style={{fontSize:'clamp(26px,4vw,38px)',margin:'9px 0 4px'}}>آزمایشگاه بازار و معاملات DRO</h1><p style={{margin:0,color:'#91a59b',fontSize:12}}>بازار زنده · چارت چندبازه‌ای · جریان سفارش · تمرین و ارزیابی استراتژی</p></div>
   <div style={{display:'flex',gap:8,flexWrap:'wrap'}}><a href="/demo-trading" style={{padding:'10px 13px',border:'1px solid #36554a',borderRadius:9,textDecoration:'none',background:'#142820',color:'#baf2ce',fontSize:12}}>میز معاملات دمو</a><a href="/trading-history" style={{padding:'10px 13px',border:'1px solid #36554a',borderRadius:9,textDecoration:'none',background:'#142820',color:'#baf2ce',fontSize:12}}>کارنامه معاملات</a><button onClick={()=>void load()} style={{padding:'10px 13px',border:'1px solid #36554a',borderRadius:9,background:'#142820',color:'#baf2ce'}}>↻ بروزرسانی</button></div>
  </header>
  <section style={{...panel,display:'flex',justifyContent:'space-between',gap:12,alignItems:'center',flexWrap:'wrap',marginBottom:13}}>
   <div><b style={{fontSize:14}}>انتخاب بازار</b><div style={{fontSize:11,color:'#8ca398',marginTop:4}}>فهرست تا ۲۰۰ جفت‌ارز USDT بر اساس حجم معاملات ۲۴ ساعته</div></div>
   <div style={{display:'flex',gap:7}}><button onClick={()=>setMarketType('FUTURES')} style={{padding:'10px 15px',borderRadius:9,border:'1px solid '+(marketType==='FUTURES'?'#55b87a':'#2a4038'),background:marketType==='FUTURES'?'#183d2a':'#0a1210',color:marketType==='FUTURES'?'#baf2ce':'#92a59a'}}>Futures · اصلی</button><button onClick={()=>setMarketType('SPOT')} style={{padding:'10px 15px',borderRadius:9,border:'1px solid '+(marketType==='SPOT'?'#55b87a':'#2a4038'),background:marketType==='SPOT'?'#183d2a':'#0a1210',color:marketType==='SPOT'?'#baf2ce':'#92a59a'}}>Spot</button></div>
   <div style={{fontSize:11,color:'#8ca398'}}> <b style={{color:'#aef0c2'}}>{quotes.length}</b> بازار معتبر · آخرین دریافت {stamp}</div>
  </section>
  {error&&<div role="alert" style={{...panel,borderColor:'#704141',color:'#ffc0c0',marginBottom:12}}>{error}</div>}
  {message&&<div role="status" style={{...panel,borderColor:'#315b46',color:'#baf2ce',marginBottom:12}}>{message}</div>}
  <div style={{display:'grid',gridTemplateColumns:'minmax(0,1fr) minmax(290px,370px)',gap:13,alignItems:'start'}}>
   <div style={{minWidth:0}}>
    <section style={{...panel,marginBottom:12}}>
     <div style={{display:'flex',justifyContent:'space-between',alignItems:'center',gap:10,flexWrap:'wrap',marginBottom:10}}>
      <div><b>{symbol}</b><span style={{fontSize:10,color:'#81958a',marginRight:8}}>{marketType} · {interval}</span></div>
      <div style={{display:'flex',gap:5,flexWrap:'wrap'}}>{intervals.map(v=><button key={v} onClick={()=>setInterval(v)} style={{padding:'6px 8px',borderRadius:7,border:'1px solid '+(interval===v?'#4b9d68':'#263a32'),background:interval===v?'#173a28':'#0a100e',color:interval===v?'#baf2ce':'#83958b',fontSize:10}}>{v}</button>)}</div>
     </div>
     {selected&&<div style={{display:'flex',gap:18,flexWrap:'wrap',marginBottom:7,fontSize:11}}><span>قیمت <b dir="ltr" style={{color:'#c6f4d2'}}>{money(selected.price)}</b></span><span>۲۴ساعت <b dir="ltr" style={{color:selected.change24h>=0?'#62df91':'#ff8290'}}>{selected.change24h>=0?'+':''}{selected.change24h.toFixed(2)}%</b></span><span>بیشینه <b dir="ltr">{money(selected.high24h)}</b></span><span>کمینه <b dir="ltr">{money(selected.low24h)}</b></span><span>حجم <b dir="ltr">{usd(selected.quoteVolume)}</b></span></div>}
     <MarketChart symbol={symbol} interval={interval} marketType={marketType} fa/>
    </section>
    <section style={panel}>
     <div style={{display:'flex',justifyContent:'space-between',gap:8,alignItems:'center',flexWrap:'wrap',marginBottom:10}}><b>بازارهای فعال</b><span style={{fontSize:10,color:'#82968a'}}>قیمت و تغییرات ۲۴ ساعته از صرافی</span></div>
     <div style={{display:'flex',gap:8,marginBottom:10,flexWrap:'wrap'}}><input value={search} onChange={e=>setSearch(e.target.value)} placeholder="جستجوی نماد مثل BTC یا SOL" style={{...field,flex:'1 1 190px'}}/><select value={sort} onChange={e=>setSort(e.target.value as any)} style={{...field,width:150}}><option value="volume">بیشترین حجم</option><option value="change">بیشترین تغییر</option><option value="price">قیمت</option></select></div>
     <div style={{maxHeight:480,overflow:'auto'}}>
      <table style={{width:'100%',borderCollapse:'collapse',fontSize:11,textAlign:'right'}}><thead style={{position:'sticky',top:0,background:'#101c18',color:'#92a79a'}}><tr>{['نماد','قیمت','تغییر ۲۴ساعت','حجم ۲۴ساعت'].map(x=><th key={x} style={{padding:'10px 7px',whiteSpace:'nowrap'}}>{x}</th>)}</tr></thead><tbody>
       {visible.map(x=><tr key={x.symbol} onClick={()=>setSymbol(x.symbol)} style={{cursor:'pointer',background:x.symbol===symbol?'#163324':'transparent',borderTop:'1px solid #1c2a23'}}><td style={{padding:'10px 7px',fontWeight:800}}>{x.baseAsset}<small style={{display:'block',fontSize:9,color:'#71847a'}}>{x.symbol}</small></td><td dir="ltr" style={{padding:'10px 7px',whiteSpace:'nowrap'}}>{money(x.price)}</td><td dir="ltr" style={{padding:'10px 7px',color:x.change24h>=0?'#62df91':'#ff8290'}}>{x.change24h>=0?'+':''}{x.change24h.toFixed(2)}%</td><td dir="ltr" style={{padding:'10px 7px',whiteSpace:'nowrap'}}>{usd(x.quoteVolume)}</td></tr>)}
       {!visible.length&&<tr><td colSpan={4} style={{padding:18,textAlign:'center',color:'#81958a'}}>{loading?'در حال دریافت بازارها…':'نمادی پیدا نشد'}</td></tr>}
      </tbody></table>
     </div>
    </section>
   </div>
   <aside style={{display:'grid',gap:12}}>
    <section style={panel}>
     <div style={{display:'flex',justifyContent:'space-between',gap:8,alignItems:'center',flexWrap:'wrap'}}><b>تحلیل ساختاری DRO · Futures</b><span style={{fontSize:10,color:'#82968a'}}>{signalLoading?'در حال تحلیل…':signalSnapshot?.fetchedAt?new Date(signalSnapshot.fetchedAt).toLocaleTimeString('fa-IR'):'—'}</span></div>
     <p style={{fontSize:10,color:'#8fa398',lineHeight:1.8,margin:'7px 0'}}>هسته قطعی تحلیل از قیمت، کندل، دفتر سفارش، جریان معاملات و داده مشتقات استفاده می‌کند؛ بدون نیاز به کلید هوش مصنوعی خارجی.</p>
     {signalError&&<div role="alert" style={{fontSize:11,color:'#ffb5b5'}}>{signalError}</div>}
     {signalSnapshot?.signal&&<div style={{display:'grid',gap:8}}>
      <div style={{display:'flex',alignItems:'center',justifyContent:'space-between',gap:8,background:'#08110e',borderRadius:9,padding:10}}>
       <b style={{fontSize:18,color:!signalSnapshot.dataValid||signalSnapshot.signal.signal==='NO TRADE'?'#e6c98a':signalSnapshot.signal.signal==='LONG'?'#75e49a':signalSnapshot.signal.signal==='SHORT'?'#ff8996':'#b8c7c0'}}>{!signalSnapshot.dataValid?'NO TRADE · DATA GATE':signalSnapshot.signal.signal}</b>
       <span style={{fontSize:11,color:'#a8b9af'}}>امتیاز {signalSnapshot.signal.score} · اطمینان {signalSnapshot.signal.confidence}%</span>
      </div>
      <div style={{display:'grid',gridTemplateColumns:'1fr 1fr',gap:7,fontSize:11}}>
       <div style={{background:'#0a120f',padding:8,borderRadius:8}}>ورود مرجع<br/><b dir="ltr">{signalSnapshot.signal.entry==null?'—':money(signalSnapshot.signal.entry)}</b></div>
       <div style={{background:'#0a120f',padding:8,borderRadius:8}}>حد ابطال / ضرر<br/><b dir="ltr">{signalSnapshot.signal.stopLoss==null?'—':money(signalSnapshot.signal.stopLoss)}</b></div>
       <div style={{background:'#0a120f',padding:8,borderRadius:8}}>هدف ۱<br/><b dir="ltr">{signalSnapshot.signal.takeProfits?.[0]==null?'—':money(signalSnapshot.signal.takeProfits[0])}</b></div>
       <div style={{background:'#0a120f',padding:8,borderRadius:8}}>هدف ۲<br/><b dir="ltr">{signalSnapshot.signal.takeProfits?.[1]==null?'—':money(signalSnapshot.signal.takeProfits[1])}</b></div>
      </div>
      <div style={{fontSize:10,color:'#a7b8ad'}}>ساختار: {signalSnapshot.signal.regime} · نسبت ریسک به بازده: {signalSnapshot.signal.riskReward??'—'}R · داده تازه: {signalSnapshot.signal.dataFresh?'بله':'خیر'}</div>
      <div style={{fontSize:11,lineHeight:1.8,color:'#a9c5b3'}}><b>شواهد</b>{signalSnapshot.signal.evidence?.length? <ul style={{margin:'4px 0',paddingRight:18}}>{signalSnapshot.signal.evidence.slice(0,5).map((x,i)=><li key={i}>{x}</li>)}</ul>:' هنوز شواهد کافی ثبت نشده است.'}</div>
      {signalSnapshot.signal.conflicts?.length>0&&<div style={{fontSize:11,lineHeight:1.8,color:'#e6c98a'}}><b>تعارض‌ها و ریسک‌ها</b><ul style={{margin:'4px 0',paddingRight:18}}>{signalSnapshot.signal.conflicts.slice(0,5).map((x,i)=><li key={i}>{x}</li>)}</ul></div>}
      {signalSnapshot.forecast&&<div style={{borderTop:'1px solid #263a32',paddingTop:8,fontSize:11,lineHeight:1.8}}><b>سناریوی {signalSnapshot.forecast.horizon}</b><div>جهت: {signalSnapshot.forecast.bias} · اطمینان: {signalSnapshot.forecast.confidence}%</div><div>بازه سناریویی: <b dir="ltr">{signalSnapshot.forecast.expectedLow==null?'—':money(signalSnapshot.forecast.expectedLow)} – {signalSnapshot.forecast.expectedHigh==null?'—':money(signalSnapshot.forecast.expectedHigh)}</b></div><div style={{color:'#e4c98e'}}>ابطال: {signalSnapshot.forecast.invalidation}</div></div>}
      {(signalSnapshot.warnings?.length??0)>0&&<div style={{fontSize:10,color:'#e6c98a',lineHeight:1.7}}>هشدار داده: {signalSnapshot.warnings?.slice(0,3).join(' · ')}</div>}
     </div>}
     <div style={{marginTop:8,fontSize:9,color:'#71877b',lineHeight:1.7}}>سیگنال فقط یک ارزیابی الگوریتمی است؛ درصد اطمینان احتمال سود یا نرخ برد اثبات‌شده نیست. در داده ناکافی، خروجی باید NO TRADE باشد.</div>
    </section>
    <section style={panel}>
     <b>پنل تمرین خرید و فروش</b><p style={{fontSize:11,color:'#91a59b',lineHeight:1.8}}>ثبت سفارش فقط در حساب آزمایشی Futures انجام می‌شود. قیمت مرجع از فید بازار گرفته می‌شود؛ اجرای واقعی صرافی نیست.</p>
     {marketType==='SPOT'?<div style={{padding:12,borderRadius:9,background:'#201b10',color:'#e7cb8b',fontSize:11,lineHeight:1.8}}>معاملات Spot هنوز به موتور کاغذی متصل نشده‌اند. برای جلوگیری از ثبت سفارش در بازار اشتباه، فرم سفارش Spot غیرفعال است.</div>:<form onSubmit={openPaper} style={{display:'grid',gap:10}}>
      <div style={{display:'grid',gridTemplateColumns:'1fr 1fr',gap:7}}><button type="button" onClick={()=>setSide('LONG')} style={{padding:11,borderRadius:8,border:'1px solid '+(side==='LONG'?'#54b77a':'#2b4037'),background:side==='LONG'?'#17442b':'#0a1210',color:'#aaf0c1'}}>LONG · خرید</button><button type="button" onClick={()=>setSide('SHORT')} style={{padding:11,borderRadius:8,border:'1px solid '+(side==='SHORT'?'#d66c79':'#2b4037'),background:side==='SHORT'?'#48212a':'#0a1210',color:'#ffb2bc'}}>SHORT · فروش</button></div>
      <label style={{fontSize:11,color:'#9fb2a7'}}>نماد و قیمت مرجع<input readOnly value={selected?selected.symbol+' · '+money(selected.price):'در انتظار قیمت'} style={{...field,marginTop:5}}/></label>
      <label style={{fontSize:11,color:'#9fb2a7'}}>حجم دارایی (خالی = محاسبه خودکار)<input type="number" min="0.00000001" step="any" value={quantity} onChange={e=>setQuantity(e.target.value)} style={{...field,marginTop:5}} placeholder="خالی بگذار تا DRO حجم را محاسبه کند"/></label>
      <label style={{fontSize:11,color:'#9fb2a7'}}>ریسک مجاز حساب (%)<input type="number" min="0.1" max="2" step="0.1" required value={riskPercent} onChange={e=>setRiskPercent(e.target.value)} style={{...field,marginTop:5}}/></label>
      <label style={{fontSize:11,color:'#9fb2a7'}}>اهرم<select value={leverage} onChange={e=>setLeverage(e.target.value)} style={{...field,marginTop:5}}>{[1,2,3,5,10,15,20].map(v=><option key={v} value={v}>{v}×</option>)}</select></label>
      <div style={{display:'grid',gridTemplateColumns:'1fr 1fr',gap:7}}><label style={{fontSize:11,color:'#9fb2a7'}}>حد ضرر<input type="number" min="0" step="any" value={stopLoss} onChange={e=>setStopLoss(e.target.value)} style={{...field,marginTop:5}} placeholder="الزامی" required/></label><label style={{fontSize:11,color:'#9fb2a7'}}>حد سود<input type="number" min="0" step="any" value={takeProfit} onChange={e=>setTakeProfit(e.target.value)} style={{...field,marginTop:5}} placeholder="اختیاری"/></label></div>
      {preview&&<div style={{padding:11,borderRadius:9,background:'#08110d',fontSize:11,lineHeight:2}}><div>ارزش اسمی: <b dir="ltr">{usd(preview.notional)}</b></div><div>مارجین تخمینی: <b dir="ltr">{usd(preview.margin)}</b></div><div>کارمزد تخمینی: <b dir="ltr">{usd(preview.fee)}</b></div><div>زیان تخمینی تا حدضرر با کارمزد: <b dir="ltr">{preview.risk===null?'حدضرر را وارد کن':usd(preview.risk)}</b></div><div>سقف ریسک درخواستی: <b>{riskPercent}% از موجودی آزاد حساب</b></div></div>}
      <button disabled={busy||!selected} type="submit" style={{padding:13,border:0,borderRadius:9,background:side==='LONG'?'#1d6a3b':'#8d3544',color:'#fff',fontWeight:900,opacity:busy ? .6 : 1}}>{busy?'در حال ثبت…':side==='LONG'?'ثبت خرید آزمایشی':'ثبت فروش آزمایشی'}</button>
     </form>}
    </section>
    <section style={panel}><b>قواعد کیفیت داده</b><ul style={{fontSize:11,color:'#91a59b',lineHeight:2.1,paddingRight:18}}><li>قیمت‌های فهرست از آمار رسمی ۲۴ ساعته صرافی می‌آیند.</li><li>چارت منتخب از WebSocket با بازیابی REST تغذیه می‌شود.</li><li>قطع ارتباط با برچسب خطا نمایش داده می‌شود؛ قیمت ساختگی جایگزین نمی‌شود.</li><li>Spot و Futures جدا هستند و نمادها با بازار اشتباه ارسال نمی‌شوند.</li></ul></section>
   </aside>
  </div>
  <footer style={{marginTop:14,fontSize:10,color:'#6e8277',textAlign:'center'}}>DRO MARKET LAB · {marketType} · {quotes.length} symbols · REST snapshot refresh 15s · selected chart WebSocket</footer>
 </div>
 </main>
}
