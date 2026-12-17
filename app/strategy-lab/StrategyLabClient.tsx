'use client';

import React, { useState } from 'react';

type TournamentRow = {
  strategyId: string;
  status: string;
  missingEvidence: string[];
  selectionScore: number | null;
  selectionBlockedReason?: string;
  train: { samples: number; expectancyPct: number | null; winRatePct: number | null; profitFactor: number | null; maxDrawdownPct: number | null };
  validation: { samples: number; expectancyPct: number | null; winRatePct: number | null; profitFactor: number | null; maxDrawdownPct: number | null };
  test: { samples: number; expectancyPct: number | null; winRatePct: number | null; profitFactor: number | null; maxDrawdownPct: number | null };
  tradeCount: number;
  validationTrades: number;
  testTrades: number;
};
type Report = { source: { symbol: string; interval: string; candleCount: number; firstOpenTime: number; lastCloseTime: number; evidenceSources: string[]; evidenceCoveragePct: number }; results: TournamentRow[]; warnings: string[] };
type VariantRow = {
  strategyId: string;
  family: string;
  status: string;
  missingEvidence: string[];
  parameters: { fastPeriod: number; slowPeriod: number; rsiPeriod: number; entryThreshold: number; volatilityMultiplier: number };
  train: { samples: number; expectancyPct: number | null; winRatePct: number | null; profitFactor: number | null; maxDrawdownPct: number | null };
  validation: { samples: number; expectancyPct: number | null; winRatePct: number | null; profitFactor: number | null; maxDrawdownPct: number | null };
  test: { samples: number; expectancyPct: number | null; winRatePct: number | null; profitFactor: number | null; maxDrawdownPct: number | null };
  selectionScore: number | null;
  researchScore: number | null;
};
type MultiWindowReport = {
  version: 'dro-multi-window-walk-forward-v1';
  generatedAt: number;
  policy: { windowSizeCandles: number; windowCount: number; windowsAreDisjoint: true; aggregationUsesValidationOnly: true; minimumQualifiedWindows: number; testSetReportingOnly: true; selected: null };
  windows: { windowIndex: number; startTime: number; endTime: number; datasetFingerprint: string; splitId: string; qualifiedFamilyCount: number; researchLeaderId: string | null }[];
  robustFamilies: { family: string; qualifiedWindows: number; medianResearchScore: number; strategyIds: string[] }[];
  warnings: string[];
};
type VariantReport = {
  status: string;
  funding: { eventsLoaded: number; coveredTradeCount: number; uncoveredTradeCount: number; coverageComplete: boolean };
  selected: null;
  researchLeader: VariantRow | null;
  results: VariantRow[];
  policy: { totalVariants: number; validationOnlySelection: true; testSetReportingOnly: true };
  source: { symbol: string; interval: string; candleCount: number };
  warnings: string[];
};
const intervals = [{value:'1m',label:'1 minute',ms:60_000},{value:'5m',label:'5 minutes',ms:300_000},{value:'15m',label:'15 minutes',ms:900_000},{value:'30m',label:'30 minutes',ms:1_800_000},{value:'1h',label:'1 hour',ms:3_600_000},{value:'4h',label:'4 hours',ms:14_400_000},{value:'1d',label:'1 day',ms:86_400_000}];
const localDateTime = (time:number) => { const date=new Date(time); return new Date(time-date.getTimezoneOffset()*60_000).toISOString().slice(0,16); };
const format = (value:number|null|undefined, digits=3) => value==null||!Number.isFinite(value)?'—':value.toFixed(digits)+'%';
const number = (value:number|null|undefined) => value==null||!Number.isFinite(value)?'—':value.toFixed(2);
const statusLabel = (value:string) => value.replaceAll('_',' ').toLowerCase();

export default function StrategyLabClient() {
  const initialEnd = Date.now()-3_600_000;
  const [token,setToken]=useState('');
  const [symbol,setSymbol]=useState('BTCUSDT');
  const [interval,setInterval]=useState('15m');
  const [start,setStart]=useState(localDateTime(Date.now()-60*86_400_000));
  const [end,setEnd]=useState(localDateTime(initialEnd));
  const [busy,setBusy]=useState(false);
  const [message,setMessage]=useState('Connect with your learning token, then ingest a historical window.');
  const [error,setError]=useState('');
  const [ingestion,setIngestion]=useState<any>(null);
  const [fundingIngestion,setFundingIngestion]=useState<any>(null);
  const [openInterestIngestion,setOpenInterestIngestion]=useState<any>(null);
  const [report,setReport]=useState<Report|null>(null);
  const [variantReport,setVariantReport]=useState<VariantReport|null>(null);
  const [multiWindowReport,setMultiWindowReport]=useState<MultiWindowReport|null>(null);
  const [lastAction,setLastAction]=useState<'ingest'|'funding'|'openInterest'|'tournament'|'variants'|null>(null);
  const activeInterval=intervals.find(item=>item.value===interval)!;
    const post=async(path:string,body:unknown)=>{
    const headers: Record<string,string> = {'Content-Type':'application/json'};
    if(token.trim()) headers.Authorization='Bearer '+token.trim();
    const response=await fetch(path,{method:'POST',headers,cache:'no-store',body:JSON.stringify(body)});
    const data=await response.json().catch(()=>({error:'Invalid server response.'}));
    if(!response.ok||!data.ok)throw new Error(data.error||'Request failed with HTTP '+response.status);
    return data;
  };

  const ingest=async()=>{
    setBusy(true);setError('');setReport(null);setVariantReport(null);setIngestion(null);setLastAction('ingest');
    try{
      const startMs=new Date(start).getTime(),endMs=new Date(end).getTime();
      if(!Number.isFinite(startMs)||!Number.isFinite(endMs)||endMs<=startMs)throw new Error('Choose a valid historical time range.');
      const startTime=Math.floor(startMs/activeInterval.ms)*activeInterval.ms;
      const endTime=Math.floor(endMs/activeInterval.ms)*activeInterval.ms;
      if(endTime>=Date.now())throw new Error('The end of the historical window must be in the past.');
      const result=await post('/api/historical-data/ingest',{symbol,interval,startTime,endTime});
      setIngestion(result);
      setMessage('Historical Futures candles ingested and stored. Run the tournament when ready.');
    }catch(e){setError(e instanceof Error?e.message:'Historical ingestion failed.');setMessage('Ingestion did not complete.');}
    finally{setBusy(false);}
  };

  const ingestFunding=async()=>{
    setBusy(true);setError('');setFundingIngestion(null);setLastAction('funding');
    try{
      const startMs=new Date(start).getTime(),endMs=new Date(end).getTime();
      if(!Number.isFinite(startMs)||!Number.isFinite(endMs)||endMs<=startMs)throw new Error('Choose a valid historical funding time range.');
      if(endMs>=Date.now())throw new Error('The end of the funding window must be in the past.');
      const result=await post('/api/historical-data/funding/ingest',{symbol,startTime:Math.floor(startMs),endTime:Math.floor(endMs)});
      setFundingIngestion(result);
      setMessage('Historical Futures funding events archived. Re-run the 512-variant evaluator to apply funding cash flows.');
    }catch(e){setError(e instanceof Error?e.message:'Funding ingestion failed.');setMessage('Funding archive was not completed.');}
    finally{setBusy(false);}
  };

  const ingestOpenInterest=async()=>{
    setBusy(true);setError('');setOpenInterestIngestion(null);setLastAction('openInterest');
    try{
      const startMs=new Date(start).getTime(),endMs=new Date(end).getTime();
      if(!Number.isFinite(startMs)||!Number.isFinite(endMs)||endMs<=startMs)throw new Error('Choose a valid historical open-interest time range.');
      if(endMs>=Date.now())throw new Error('The end of the open-interest window must be in the past.');
      if(endMs-startMs>30*86_400_000)throw new Error('Binance historical open-interest data is available only for the latest 30 days. Shorten the selected range.');
      if(!['5m','15m','30m','1h','2h','4h','6h','12h','1d'].includes(interval))throw new Error('Binance open-interest statistics support 5m, 15m, 30m, 1h, 2h, 4h, 6h, 12h and 1d only. Choose a supported period.');
      const result=await post('/api/historical-data/open-interest/ingest',{symbol,period:interval,startTime:Math.floor(startMs),endTime:Math.floor(endMs)});
      setOpenInterestIngestion(result);
      setMessage('Historical open-interest observations archived. Missing periods are preserved as missing, never filled with invented values.');
    }catch(e){setError(e instanceof Error?e.message:'Open-interest ingestion failed.');setMessage('Open-interest archive was not completed.');}
    finally{setBusy(false);}
  };

  const runTournament=async()=>{
    setBusy(true);setError('');setReport(null);setLastAction('tournament');
    try{
      const result=await post('/api/strategy-tournament',{symbol,interval,limit:10_000});
      setReport(result.report);
      setMessage('Tournament completed using persisted Binance USD-M Futures candles. No live orders were created.');
    }catch(e){setError(e instanceof Error?e.message:'Tournament failed.');setMessage('Tournament did not complete.');}
    finally{setBusy(false);}
  };

  const runVariants=async()=>{
    setBusy(true);setError('');setVariantReport(null);setLastAction('variants');
    try{
      const result=await post('/api/strategy-variant-walk-forward',{symbol,interval,limit:10_000,horizonBars:12});
      setVariantReport(result.report);
      setMessage('512 variant configurations evaluated with archived funding coverage where available. Final selection remains disabled; no live orders were created.');
    }catch(e){setError(e instanceof Error?e.message:'512-variant evaluation failed.');setMessage('Variant evaluation did not complete.');}
    finally{setBusy(false);}
  };


  const runMultiWindow=async()=>{
    setBusy(true);setError('');setMultiWindowReport(null);setLastAction('variants');
    try{
      const result=await post('/api/strategy-variant-walk-forward',{symbol,interval,limit:10_000,horizonBars:12,multiWindow:true,windowSizeCandles:600,maximumWindows:4});
      if(!result.multiWindowReport)throw new Error('The server did not return a multi-window research report.');
      setMultiWindowReport(result.multiWindowReport);
      setMessage('Multi-window robustness research completed. Family aggregation uses validation only; TEST remains reporting-only.');
    }catch(e){setError(e instanceof Error?e.message:'Multi-window research failed.');setMessage('Multi-window research did not complete.');}
    finally{setBusy(false);}
  };

  const clearToken=()=>setToken('');
  const cell=(value:unknown)=>String(value??'—');
  const styles:Record<string,React.CSSProperties>={
    page:{minHeight:'100vh',background:'#05070a',color:'#f4f7fb',padding:'clamp(16px,3vw,32px) clamp(12px,2.5vw,24px) 72px',fontFamily:'Inter,system-ui,sans-serif',boxSizing:'border-box',width:'100%',overflowX:'hidden'},
    wrap:{maxWidth:1250,width:'100%',minWidth:0,margin:'0 auto'},
    panel:{background:'linear-gradient(145deg,#0d1219,#090d12)',border:'1px solid #202936',borderRadius:16,padding:'clamp(12px,2.2vw,20px)',marginTop:16,minWidth:0,maxWidth:'100%',boxSizing:'border-box'},
    label:{display:'block',fontSize:11,color:'#9aa6b7',marginBottom:7,fontWeight:700},
    input:{width:'100%',maxWidth:'100%',boxSizing:'border-box',background:'#080c11',color:'#edf2f8',border:'1px solid #2a3442',borderRadius:9,padding:'11px 12px',fontSize:13,minWidth:0,minHeight:44},
    button:{background:'#153a28',border:'1px solid #2d754b',color:'#b8f5cd',borderRadius:9,padding:'11px 14px',fontWeight:800,cursor:'pointer',minHeight:44,maxWidth:'100%',whiteSpace:'normal',lineHeight:1.35},
    secondary:{background:'#101923',border:'1px solid #344254',color:'#d2dbe7',borderRadius:9,padding:'11px 14px',fontWeight:800,cursor:'pointer',minHeight:44,maxWidth:'100%',whiteSpace:'normal',lineHeight:1.35},
    muted:{color:'#8793a4',fontSize:12,lineHeight:1.6},
    grid:{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(min(100%,190px),1fr))',gap:12,minWidth:0},
    tableWrap:{overflowX:'auto',overscrollBehaviorX:'contain',WebkitOverflowScrolling:'touch',maxWidth:'100%',minWidth:0,marginTop:12},
    th:{textAlign:'left',fontSize:10,color:'#91a0b3',padding:'11px 10px',borderBottom:'1px solid #293341',whiteSpace:'nowrap'},
    td:{fontSize:12,padding:'12px 10px',borderBottom:'1px solid #1b2530',whiteSpace:'nowrap'},
  };

  return <main style={styles.page}><div style={styles.wrap}>
    <a href="/" style={{color:'#80e5a5',textDecoration:'none',fontSize:12,fontWeight:800}}>← MARKET INTELLIGENCE</a>
    <div style={{marginTop:22,display:'flex',justifyContent:'space-between',gap:16,flexWrap:'wrap',alignItems:'end'}}>
      <div><div style={{fontSize:10,color:'#70df9a',fontWeight:900,letterSpacing:'.16em'}}>DRO · RESEARCH WORKSPACE</div><h1 style={{fontSize:'clamp(30px,5vw,52px)',letterSpacing:'-.05em',margin:'8px 0'}}>Historical Strategy Lab</h1><p style={styles.muted}>Collect real USD-M Futures history, persist its provenance, and compare strategies on chronological train / validation / test partitions.</p></div>
      <span style={{fontSize:10,border:'1px solid #3c3320',color:'#e6c27a',padding:'7px 10px',borderRadius:99}}>PAPER RESEARCH · NO LIVE ORDERS</span>
    </div>

    <section style={styles.panel}>
      <h2 style={{fontSize:16,margin:'0 0 14px'}}>1. Secure connection and data window</h2>
      <div style={styles.grid}>
        <div style={{gridColumn:'1 / -1'}}><label style={styles.label}>Learning write token (used only in this page session)</label><input style={styles.input} type="password" autoComplete="off" value={token} onChange={e=>setToken(e.target.value)} placeholder="Enter DRO_LEARNING_TOKEN" /><div style={{...styles.muted,marginTop:6}}>The token is not saved to local storage; it is sent only to the DRO research endpoints below.</div></div>
        <div><label style={styles.label}>Futures symbol</label><input style={styles.input} value={symbol} onChange={e=>setSymbol(e.target.value.toUpperCase())} maxLength={20}/></div>
        <div><label style={styles.label}>Timeframe</label><select style={styles.input} value={interval} onChange={e=>setInterval(e.target.value)}>{intervals.map(item=><option key={item.value} value={item.value}>{item.value} · {item.label}</option>)}</select></div>
        <div><label style={styles.label}>History start (local time)</label><input style={styles.input} type="datetime-local" value={start} onChange={e=>setStart(e.target.value)}/></div>
        <div><label style={styles.label}>History end (local time)</label><input style={styles.input} type="datetime-local" value={end} onChange={e=>setEnd(e.target.value)}/></div>
      </div>
      <div style={{display:'flex',gap:10,flexWrap:'wrap',marginTop:16}}>
        <button style={styles.button} disabled={busy} onClick={ingest}>{busy&&lastAction==='ingest'?'INGESTING…':'INGEST & SAVE FUTURES HISTORY'}</button>
        <button style={styles.secondary} disabled={busy} onClick={ingestFunding}>{busy&&lastAction==='funding'?'ARCHIVING FUNDING…':'ARCHIVE HISTORICAL FUNDING'}</button>
        <button style={styles.secondary} disabled={busy} onClick={ingestOpenInterest}>{busy&&lastAction==='openInterest'?'ARCHIVING OPEN INTEREST…':'ARCHIVE HISTORICAL OPEN INTEREST'}</button>
        <button style={styles.secondary} disabled={busy} onClick={runTournament}>{busy&&lastAction==='tournament'?'RUNNING…':'RUN 12-FAMILY TOURNAMENT'}</button>
        <button style={styles.button} disabled={busy} onClick={runVariants}>{busy&&lastAction==='variants'?'EVALUATING 512…':'EVALUATE 512 VARIANTS'}</button>
        <button style={styles.secondary} disabled={busy} onClick={runMultiWindow}>MULTI-WINDOW ROBUSTNESS</button>
        <button style={styles.secondary} disabled={busy||!token} onClick={clearToken}>CLEAR TOKEN</button>
      </div>
      <p style={{...styles.muted,marginBottom:0}}>{message}</p>
      {error&&<p role="alert" style={{color:'#ff8792',fontSize:12,marginBottom:0}}>{error}</p>}
    </section>

    {ingestion&&<section style={styles.panel}><h2 style={{fontSize:15,marginTop:0}}>2. Ingestion receipt</h2><div style={styles.grid}>
      <div><div style={styles.label}>Source</div><strong>{cell(ingestion.source?.id)}</strong></div>
      <div><div style={styles.label}>Closed candles received</div><strong>{cell(ingestion.receivedCandles)}</strong></div>
      <div><div style={styles.label}>Inserted / updated</div><strong>{cell(ingestion.insertedOrUpdatedCandles)}</strong></div>
      <div><div style={styles.label}>Storage</div><strong>{cell(ingestion.storage)}</strong></div>
    </div><p style={styles.muted}>Contiguous: {String(ingestion.contiguous)} · {ingestion.symbol} · {ingestion.interval}</p></section>}

    {fundingIngestion&&<section style={styles.panel}><h2 style={{fontSize:15,marginTop:0}}>Funding archive receipt</h2><div style={styles.grid}>
      <div><div style={styles.label}>Funding events received</div><strong>{cell(fundingIngestion.receivedEvents)}</strong></div>
      <div><div style={styles.label}>Inserted / updated</div><strong>{cell(fundingIngestion.insertedOrUpdatedEvents)}</strong></div>
      <div><div style={styles.label}>Coverage recorded</div><strong>{String(fundingIngestion.coverageRecorded)}</strong></div>
      <div><div style={styles.label}>Storage</div><strong>{cell(fundingIngestion.storage)}</strong></div>
    </div><p style={styles.muted}>{fundingIngestion.symbol} · complete paginated archive window · no exchange orders</p></section>}

    {openInterestIngestion&&<section style={styles.panel}><h2 style={{fontSize:15,marginTop:0}}>Open-interest archive receipt</h2><div style={styles.grid}>
      <div><div style={styles.label}>Observations received</div><strong>{cell(openInterestIngestion.receivedPoints)}</strong></div>
      <div><div style={styles.label}>Inserted / updated</div><strong>{cell(openInterestIngestion.insertedOrUpdatedPoints)}</strong></div>
      <div><div style={styles.label}>Request window archived</div><strong>{String(openInterestIngestion.requestWindowArchived)}</strong></div>
      <div><div style={styles.label}>Storage</div><strong>{cell(openInterestIngestion.storage)}</strong></div>
    </div><p style={styles.muted}>{openInterestIngestion.symbol} · {openInterestIngestion.period} · {openInterestIngestion.caveat}</p></section>}

    {report&&<section style={styles.panel}><h2 style={{fontSize:16,margin:'0 0 8px'}}>3. Strategy tournament results</h2>
      <p style={styles.muted}>{report.source.symbol} · {report.source.interval} · {report.source.candleCount.toLocaleString()} persisted candles · evidence coverage {report.source.evidenceCoveragePct}%</p>
      <div style={styles.tableWrap}><table style={{borderCollapse:'collapse',width:'100%',minWidth:900}}><thead><tr>{['Strategy','Status','Validation N','Validation expectancy','Win rate','Profit factor','Max drawdown','Test N','Score'].map(name=><th key={name} style={styles.th}>{name}</th>)}</tr></thead>
      <tbody>{report.results.map(row=><tr key={row.strategyId}>
        <td style={styles.td}><strong>{row.strategyId}</strong>{row.missingEvidence.length>0&&<div style={{color:'#d8a85f',fontSize:10,marginTop:4}}>Needs: {row.missingEvidence.join(', ')}</div>}{row.selectionBlockedReason&&<div style={{color:'#d8a85f',fontSize:10,marginTop:4}}>Ranking blocked: funding costs incomplete</div>}</td>
        <td style={styles.td}><span style={{color:row.status==='EVALUATED'?'#75e4a0':row.status==='BLOCKED_MISSING_EVIDENCE'?'#e7bb72':'#a8b4c5'}}>{statusLabel(row.status)}</span></td>
        <td style={styles.td}>{row.validation.samples}</td><td style={styles.td}>{format(row.validation.expectancyPct)}</td><td style={styles.td}>{format(row.validation.winRatePct,1)}</td><td style={styles.td}>{number(row.validation.profitFactor)}</td><td style={styles.td}>{format(row.validation.maxDrawdownPct)}</td><td style={styles.td}>{row.test.samples}</td><td style={styles.td}>{number(row.selectionScore)}</td>
      </tr>)}</tbody></table></div>
      <div style={{marginTop:16,padding:13,border:'1px solid #5b4724',borderRadius:10,background:'#17130b',color:'#e8c98d',fontSize:12,lineHeight:1.6}}>Important: this dataset does not yet include historical Futures funding payments. Fees and slippage are assumptions; rankings are preliminary research only and must not authorize live trading.</div>
      {report.warnings.map((warning,index)=><p key={index} style={{...styles.muted,margin:'8px 0 0'}}>• {warning}</p>)}
    </section>}

    {variantReport&&<section style={styles.panel}>
      <h2 style={{fontSize:16,margin:'0 0 8px'}}>4. DRO 512-variant Walk-Forward</h2>
      <p style={styles.muted}>{variantReport.source.symbol} · {variantReport.source.interval} · {variantReport.source.candleCount.toLocaleString()} candles · {variantReport.policy.totalVariants} variants · TRAIN / VALIDATION / TEST</p>
      <div style={{padding:13,border:'1px solid #5b4724',borderRadius:10,background:'#17130b',color:'#e8c98d',fontSize:12,lineHeight:1.6}}>
        Status: {statusLabel(variantReport.status)}. Funding events loaded: {variantReport.funding.eventsLoaded}. Covered trade intervals: {variantReport.funding.coveredTradeCount}; uncovered: {variantReport.funding.uncoveredTradeCount}. {variantReport.funding.coverageComplete?'Funding coverage is complete; final selection still requires independent TEST review and execution governance.':'Incomplete funding coverage blocks research ranking. The research leader is not a trade recommendation.'}
      </div>
      {variantReport.researchLeader&&<div style={{marginTop:12,padding:13,border:'1px solid #31523d',borderRadius:10,background:'#0d1711'}}>
        <div style={{fontSize:10,color:'#85d9a3',fontWeight:800}}>VALIDATION-ONLY RESEARCH LEADER</div>
        <strong style={{display:'block',marginTop:5}}>{variantReport.researchLeader.strategyId}</strong>
        <div style={styles.muted}>Family: {variantReport.researchLeader.family} · Research score: {number(variantReport.researchLeader.researchScore)} · Validation samples: {variantReport.researchLeader.validation.samples}</div>
        <div style={styles.muted}>Parameters: EMA {variantReport.researchLeader.parameters.fastPeriod}/{variantReport.researchLeader.parameters.slowPeriod} · RSI {variantReport.researchLeader.parameters.rsiPeriod} · Entry {variantReport.researchLeader.parameters.entryThreshold} · ATR multiplier {variantReport.researchLeader.parameters.volatilityMultiplier}</div>
      </div>}
      <div style={styles.tableWrap}><table style={{borderCollapse:'collapse',width:'100%',minWidth:1050}}><thead><tr>{['Variant','Family','Status','Validation N','Validation expectancy','PF','Drawdown','Test N','Research score'].map(name=><th key={name} style={styles.th}>{name}</th>)}</tr></thead>
      <tbody>{variantReport.results.slice(0,60).map(row=><tr key={row.strategyId}>
        <td style={styles.td}><strong>{row.strategyId}</strong>{row.missingEvidence.length>0&&<div style={{color:'#d8a85f',fontSize:10,marginTop:4}}>Needs: {row.missingEvidence.join(', ')}</div>}</td>
        <td style={styles.td}>{row.family}</td>
        <td style={styles.td}>{statusLabel(row.status)}</td>
        <td style={styles.td}>{row.validation.samples}</td>
        <td style={styles.td}>{format(row.validation.expectancyPct)}</td>
        <td style={styles.td}>{number(row.validation.profitFactor)}</td>
        <td style={styles.td}>{format(row.validation.maxDrawdownPct)}</td>
        <td style={styles.td}>{row.test.samples}</td>
        <td style={styles.td}>{number(row.researchScore)}</td>
      </tr>)}</tbody></table></div>
      <p style={styles.muted}>Showing the first 60 of {variantReport.results.length} variants. Full metrics remain in the API response. Research scores are provisional; final selectionScore remains null.</p>
      {variantReport.warnings.map((warning,index)=><p key={index} style={{...styles.muted,margin:'8px 0 0'}}>• {warning}</p>)}
    </section>}

    {multiWindowReport&&<section style={styles.panel}>
      <h2 style={{fontSize:16,margin:'0 0 8px'}}>5. Multi-window family robustness</h2>
      <p style={styles.muted}>Windows: {multiWindowReport.windows.length} · {multiWindowReport.policy.windowSizeCandles.toLocaleString()} candles each · minimum qualified windows: {multiWindowReport.policy.minimumQualifiedWindows}. Each window has its own dataset fingerprint and split identity.</p>
      <div style={styles.tableWrap}><table style={{borderCollapse:'collapse',width:'100%',minWidth:760}}><thead><tr>{['Family','Qualified windows','Median validation research score','Qualified variants'].map(name=><th key={name} style={styles.th}>{name}</th>)}</tr></thead>
      <tbody>{multiWindowReport.robustFamilies.map(row=><tr key={row.family}><td style={styles.td}><strong>{row.family}</strong></td><td style={styles.td}>{row.qualifiedWindows}/{multiWindowReport.windows.length}</td><td style={styles.td}>{number(row.medianResearchScore)}</td><td style={styles.td}>{row.strategyIds.length}</td></tr>)}</tbody></table></div>
      <div style={{...styles.tableWrap,marginTop:16}}><table style={{borderCollapse:'collapse',width:'100%',minWidth:760}}><thead><tr>{['Window','Start','End','Qualified families','Research leader','Split identity'].map(name=><th key={name} style={styles.th}>{name}</th>)}</tr></thead>
      <tbody>{multiWindowReport.windows.map(row=><tr key={row.windowIndex}><td style={styles.td}>{row.windowIndex+1}</td><td style={styles.td}>{new Date(row.startTime).toLocaleString()}</td><td style={styles.td}>{new Date(row.endTime).toLocaleString()}</td><td style={styles.td}>{row.qualifiedFamilyCount}</td><td style={styles.td}>{row.researchLeaderId??'—'}</td><td style={styles.td}><span title={row.datasetFingerprint+' / '+row.splitId}>{row.splitId.slice(0,12)}…</span></td></tr>)}</tbody></table></div>
      {multiWindowReport.robustFamilies.length===0&&<p style={{...styles.muted,color:'#e6c27a'}}>No family met the minimum qualification count. This is a valid abstention, not a reason to lower the evidence threshold.</p>}
      <p style={styles.muted}>Robustness is historical consistency, not a win-probability estimate or live-trading authorization. Disjoint windows are not statistically independent market outcomes.</p>
      {multiWindowReport.warnings.map((warning,index)=><p key={index} style={{...styles.muted,margin:'8px 0 0'}}>• {warning}</p>)}
    </section>}

    <section style={{...styles.panel,borderColor:'#1c2a22'}}><h2 style={{fontSize:14,marginTop:0}}>Safety guarantees in this workspace</h2><ul style={{...styles.muted,paddingLeft:18,marginBottom:0}}><li>Futures data is stored separately from Spot and never silently substituted.</li><li>Open candles, malformed OHLCV and discontinuous history are rejected.</li><li>Selection uses Validation only; Test is reporting-only.</li><li>Missing derivatives, order-flow, liquidation, higher-timeframe and news evidence keeps dependent strategies blocked.</li><li>No API in this workspace creates, modifies or closes an exchange order.</li></ul></section>
  </div></main>;
}
