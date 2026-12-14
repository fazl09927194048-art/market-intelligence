'use client';
import React,{useRef,useState} from 'react';
import { prepareChartImage } from '@/lib/browser-chart-image';

export default function ImageScanner({symbol,interval,fa}:{symbol:string;interval:string;fa:boolean}){
  const [imageData,setImageData]=useState('');
  const [result,setResult]=useState<any>(null);
  const [loading,setLoading]=useState(false);
  const [error,setError]=useState('');
  const selectionRef=useRef(0);
  const read=async(file:File)=>{
    const selection=++selectionRef.current;
    setError('');setResult(null);setImageData('');
    try{const encoded=await prepareChartImage(file,{maxInputBytes:12*1024*1024,maxDataUrlChars:14_000_000,maxDimension:2400});if(selection===selectionRef.current)setImageData(encoded);}
    catch(e){if(selection===selectionRef.current)setError(e instanceof Error?e.message:(fa?'خطا در آماده‌سازی تصویر.':'Could not prepare the image.'));}
  };
  const scan=async()=>{
    if(!imageData)return;
    setLoading(true);setError('');
    try{
      const res=await fetch('/api/image-scan',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({imageData,symbol,interval})});
      const data=await res.json();
      if(!res.ok||!data.ok)throw new Error(data.error||'IMAGE_SCAN_FAILED');
      setResult(data);
    }catch(e){setError(e instanceof Error?e.message:'IMAGE_SCAN_FAILED')}
    finally{setLoading(false)}
  };
  const img=result?.image||null, plan=result?.imageTradePlan||null, analysis=result?.analysis||null;
  return <section className="section imageScanner" id="image-scan">
    <div className="sectionHead"><h2>{fa?'اسکن کامل نمودار':'FULL CHART SCAN'}</h2><small>{fa?'تصویر → بیناییِ اختیاری → تحلیلگران → DRO':'IMAGE → OPTIONAL VISION → SPECIALISTS → DRO'}</small></div>
    <div className="body">
      <input type="file" accept="image/png,image/jpeg,image/webp" onChange={e=>{const input=e.currentTarget;const f=input.files?.[0];if(f)void read(f);input.value=''}} />
      {imageData&&<img src={imageData} alt="Chart preview" style={{maxWidth:'100%',maxHeight:420,display:'block',margin:'14px 0',borderRadius:12}} />}
      <button className="deep" onClick={scan} disabled={!imageData||loading}>{loading?(fa?'در حال اسکن…':'SCANNING…'):(fa?'اسکن تصویر':'SCAN IMAGE')}</button>
      {error&&<p className="bullet">{error}</p>}
      {img&&<div className="statGrid" style={{marginTop:16}}>
        <article><small>DIRECTION</small><strong>{img.direction||'UNKNOWN'}</strong><span>{Number(img.confidence||0)}% confidence</span></article>
        <article><small>VISUAL QUALITY</small><strong>{img.visualQuality??'—'}</strong><span>{img.timeframe||interval}</span></article>
        <article><small>STRUCTURE</small><strong>{img.marketStructure||'—'}</strong><span>{img.trend||'—'}</span></article>
        <article><small>PLAN</small><strong>{plan?.available?'IMAGE PLAN READY':'EVIDENCE LIMITED'}</strong><span>{plan?.riskReward?'R:R '+plan.riskReward:'—'}</span></article>
      </div>}
      {img&&<div className="body" style={{marginTop:16}}>
        <h3>{fa?'شواهد استخراج‌شده از تصویر':'IMAGE EVIDENCE'}</h3>
        <p><b>Visible price:</b> {img.lastVisiblePrice??'—'} · <b>Support:</b> {(img.support||[]).join(', ')||'—'} · <b>Resistance:</b> {(img.resistance||[]).join(', ')||'—'}</p>
        <p><b>Patterns:</b> {(img.patterns||[]).join(', ')||'—'}</p>
        <ul>{(img.evidence||[]).map((item:any,i:number)=><li key={i}>{typeof item==='string'?item:(item.summary||item.text||JSON.stringify(item))}</li>)}</ul>
        {(img.uncertainty||[]).length>0&&<div><b>Uncertainty / missing evidence</b><ul>{img.uncertainty.map((item:string,i:number)=><li key={i}>{item}</li>)}</ul></div>}
        {plan&&<p><b>Estimated P/L per $1,000:</b> SL {plan.stopLossPnlPer1000Usd??'—'} USD · TP {(plan.takeProfitPnlPer1000Usd||[]).join(' / ')||'—'} USD</p>}
      </div>}
      {(result?.warnings||[]).length>0&&<div className="body" style={{marginTop:12}}><b>{fa?'هشدارهای اسکن':'SCAN WARNINGS'}</b><ul>{result.warnings.map((w:string,i:number)=><li key={i}>{w}</li>)}</ul></div>}
      {analysis?.analysts?.length>0&&<details style={{marginTop:14}}><summary>{fa?'گزارش تمام تحلیل‌گران':'ALL SPECIALIST ANALYST REPORTS'} ({analysis.analysts.length})</summary><div className="body">{analysis.analysts.map((a:any)=><article key={a.id} style={{padding:'10px 0',borderBottom:'1px solid #25312c'}}><b>{a.name||a.id}</b> · {a.direction} · Score {a.score} · Confidence {a.confidence}%<p>{a.thesis}</p>{(a.evidence||[]).map((e:string,i:number)=><small key={i} style={{display:'block'}}>{e}</small>)}{(a.conflicts||[]).map((c:string,i:number)=><small key={'c'+i} style={{display:'block',color:'#f0b36b'}}>⚠ {c}</small>)}</article>)}</div></details>}
      {analysis&&<div className="body" style={{marginTop:16}}>
        <p><b>{fa?'تصمیم DRO: ':'DRO DECISION: '}</b>{analysis.tradePlan?.side||'NO TRADE'} · {analysis.tradePlan?.confidence??analysis.consensus?.confidence??0}%</p>
        <p>{fa?'ورود: ':'Entry: '}{analysis.tradePlan?.entry??'—'} · SL: {analysis.tradePlan?.stopLoss??'—'} · TP: {analysis.tradePlan?.takeProfit??'—'}</p>
        <p>{fa?'وضعیت ابطال: ':'Invalidation: '}{analysis.invalidation?.status||'—'}</p>
        <p className="muted">{analysis.tradePlan?.analysis||''}</p>
      </div>}
    </div>
  </section>;
}
