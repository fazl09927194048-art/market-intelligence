'use client';
import React,{useCallback,useEffect,useMemo,useState} from 'react';
import styles from './markets.module.css';

type Candle={time:number;open:number;high:number;low:number;close:number;volume:number;trades?:number};
type Asset={symbol:string;name:string;price:number;change24h:number;volume24h?:number;high24h?:number;low24h?:number;source?:string;quality?:string};
type BookLevel={price:number;quantity:number;value:number};
type OrderBook={marketType?:'SPOT'|'FUTURES';symbol:string;bids:BookLevel[];asks:BookLevel[];buyValue:number;sellValue:number;buyPct:number;sellPct:number;imbalance:number;latencyMs:number;fetchedAt:string;dataValid:boolean};
type FuturesMetrics={exchange:string;symbol:string;fundingRate:number;nextFundingTime:number|null;markPrice:number;indexPrice:number|null;openInterest:number;longAccountRatio?:number|null;shortAccountRatio?:number|null;longShortRatio?:number|null;longShortUpdatedAt?:number|null;dataValid:boolean;fetchedAt:string};
type CrossQuote={exchange:'BINANCE'|'TOOBIT'|'BYBIT'|'OKX';symbol:string;base:string;price:number;change24h:number;volume24h:number;fetchedAt:number;source:string};
type CrossBook={exchange:CrossQuote['exchange'];symbol:string;bid:number;ask:number;bidQty:number;askQty:number;fetchedAt:number;latencyMs:number};
const intervals=['1m','5m','15m','30m','1h','4h','1d','1w'];
const fmt=(v:number)=>Number.isFinite(v)?new Intl.NumberFormat('en-US',{maximumFractionDigits:v>=100?2:v>=1?4:8}).format(v):'—';
const money=(v:number)=>Number.isFinite(v)?'$'+fmt(v):'—';
const percent=(v:number)=>Number.isFinite(v)?(v>=0?'+':'')+v.toFixed(2)+'%':'—';
const baseAssetLabel=(value:string)=>value.replace(/(-SWAP-USDT|-USDT-SWAP)$/,'').replace(/USDT$/,'').replace(/-USDT$/,'');

export default function MarketsTerminal(){
 const [market,setMarket]=useState<'SPOT'|'FUTURES'>('FUTURES');
 const [exchange,setExchange]=useState<'BINANCE'|'TOOBIT'|'BYBIT'|'OKX'>('BINANCE');
 const [symbol,setSymbol]=useState('BTCUSDT');
 const [interval,setInterval]=useState('15m');
 const [assets,setAssets]=useState<Asset[]>([]);
 const [prices,setPrices]=useState<Record<string,number>>({});
 const [candles,setCandles]=useState<Candle[]>([]);
 const [loading,setLoading]=useState(true);
 const [feed,setFeed]=useState<'CONNECTING'|'LIVE'|'REST'>('CONNECTING');
 const [error,setError]=useState('');
 const [search,setSearch]=useState('');
 const [showVolume,setShowVolume]=useState(true);
 const [showSma,setShowSma]=useState(false);
 const [selectedTab,setSelectedTab]=useState<'ALL'|'GAINERS'|'LOSERS'>('ALL');
 const [lastUpdate,setLastUpdate]=useState<number|null>(null);
 const [ticker,setTicker]=useState<any>(null);
 const [book,setBook]=useState<OrderBook|null>(null);
 const [bookError,setBookError]=useState('');
 const [metrics,setMetrics]=useState<FuturesMetrics|null>(null);
 const [metricsError,setMetricsError]=useState('');
 const [crossQuotes,setCrossQuotes]=useState<CrossQuote[]>([]);
 const [crossStatus,setCrossStatus]=useState('Loading exchange comparison…');
 const [crossBooks,setCrossBooks]=useState<CrossBook[]>([]);
 const [bookCompareStatus,setBookCompareStatus]=useState('Waiting for order books…');

 const loadMarkets=useCallback(async()=>{
  try{
   const r=await fetch('/api/exchange-markets?type='+market+'&exchange='+exchange,{cache:'no-store'});const d=await r.json();
   if(!r.ok||d.dataValid!==true||!Array.isArray(d.markets))throw new Error(d.error||'Exchange market catalogue unavailable');
   const rows:Asset[]=d.markets.map((x:any)=>({symbol:String(x.symbol),name:String(x.name||x.baseAsset),price:Number(x.price),change24h:Number(x.change24h),volume24h:Number(x.volume24h),high24h:Number(x.high24h),low24h:Number(x.low24h),source:x.source,quality:x.quality}));
   setAssets(rows);const next:Record<string,number>={};for(const row of rows)if(Number.isFinite(row.price)&&row.price>0)next[row.symbol]=row.price;setPrices(next);
   if(rows.length)setSymbol(selected=>rows.some(x=>x.symbol===selected)?selected:rows[0].symbol);
  }catch(e){setError(e instanceof Error?e.message:'Exchange markets unavailable');}
 },[market,exchange]);
 const loadCandles=useCallback(async()=>{
  setLoading(true);setError('');setCandles([]);
  try{const endpoint=exchange==='OKX'?'/api/okx-klines':exchange==='BYBIT'?'/api/bybit-klines':exchange==='TOOBIT'?'/api/toobit-klines':market==='SPOT'?'/api/spot-klines':'/api/klines';
   const r=await fetch(endpoint+'?symbol='+encodeURIComponent(symbol)+'&interval='+encodeURIComponent(interval)+'&market='+market+'&limit=180',{cache:'no-store'});
   const d=await r.json();if(!r.ok||!Array.isArray(d.candles))throw new Error(d.error||'Candle feed unavailable');
   const rows=d.candles.map((c:any)=>({time:Number(c.time),open:Number(c.open),high:Number(c.high),low:Number(c.low),close:Number(c.close),volume:Number(c.volume),trades:Number(c.trades)})).filter((c:Candle)=>[c.time,c.open,c.high,c.low,c.close,c.volume].every(Number.isFinite));
   if(!rows.length)throw new Error('No valid candles');setCandles(rows);setLastUpdate(Date.now());
  }catch(e){setError(e instanceof Error?e.message:'Market data unavailable')}finally{setLoading(false)}
 },[market,exchange,symbol,interval]);
 useEffect(()=>{loadMarkets();const id=window.setInterval(loadMarkets,15000);return()=>window.clearInterval(id)},[loadMarkets]);
 useEffect(()=>{loadCandles()},[loadCandles]);
 useEffect(()=>{
  let dead=false,ws:WebSocket|null=null,retry:number|undefined,attempt=0,lastMessageAt=Date.now(),pongTimeout:number|undefined;
  setTicker(null);setFeed('CONNECTING');setCandles([]);
  const schedule=()=>{if(dead||retry)return;setFeed('REST');retry=window.setTimeout(()=>{retry=undefined;attempt++;connect()},Math.min(15000,1000*2**attempt))};
  const connect=()=>{
   if(dead)return;setFeed('CONNECTING');
   try{
    if(exchange==='BYBIT'){
     const bybitInterval:Record<string,string>={'1m':'1','5m':'5','15m':'15','30m':'30','1h':'60','4h':'240','1d':'D','1w':'W'};
     ws=new WebSocket(market==='SPOT'?'wss://stream.bybit.com/v5/public/spot':'wss://stream.bybit.com/v5/public/linear');
     ws.onopen=()=>{attempt=0;if(!dead){ws?.send(JSON.stringify({op:'subscribe',args:['kline.'+(bybitInterval[interval]||'15')+'.'+symbol]}));setFeed('LIVE')}};
     ws.onmessage=e=>{try{const p=JSON.parse(e.data);if(!Array.isArray(p.data))return;const rows=p.data.map((r:any)=>({time:Number(r.start),open:Number(r.open),high:Number(r.high),low:Number(r.low),close:Number(r.close),volume:Number(r.volume)})).filter((r:Candle)=>[r.time,r.open,r.high,r.low,r.close,r.volume].every(Number.isFinite)&&Number.isSafeInteger(r.time)&&r.time>0&&r.open>0&&r.high>=Math.max(r.open,r.close,r.low)&&r.low<=Math.min(r.open,r.close)&&r.volume>=0);if(!rows.length)return;setCandles(prev=>{const next=prev.slice();for(const candle of rows){const i=next.findIndex(x=>x.time===candle.time);if(i>=0)next[i]=candle;else next.push(candle)}return next.sort((a,b)=>a.time-b.time).slice(-180)});const last=rows[rows.length-1];setTicker({price:last.close,high:last.high,low:last.low,volume:last.volume});setLastUpdate(Date.now())}catch{}};
    }else if(exchange==='TOOBIT'){
     ws=new WebSocket('wss://stream.toobit.com/quote/ws/v1');
     ws.onopen=()=>{attempt=0;if(!dead){ws?.send(JSON.stringify({symbol,topic:'kline_'+interval,event:'sub',params:{binary:false}}));setFeed('LIVE')}};
     ws.onmessage=e=>{try{
      const payload=JSON.parse(e.data);if(!Array.isArray(payload.data))return;
      const rows=payload.data.map((row:any)=>({time:Number(row.t),open:Number(row.o),high:Number(row.h),low:Number(row.l),close:Number(row.c),volume:Number(row.v)}))
       .filter((row:Candle)=>[row.time,row.open,row.high,row.low,row.close,row.volume].every(Number.isFinite)&&Number.isSafeInteger(row.time)&&row.time>0&&row.open>0&&row.high>=Math.max(row.open,row.close,row.low)&&row.low<=Math.min(row.open,row.close)&&row.volume>=0);
      if(!rows.length)return;
      setCandles(prev=>{const next=prev.slice();for(const candle of rows){const i=next.findIndex(x=>x.time===candle.time);if(i>=0)next[i]=candle;else next.push(candle)}return next.sort((a,b)=>a.time-b.time).slice(-180)});
      const last=rows[rows.length-1];setTicker({price:last.close,high:last.high,low:last.low,volume:last.volume});setLastUpdate(Date.now());
     }catch{}};
    }else if(exchange==='OKX'){
     const okxInterval:Record<string,string>={'1m':'candle1m','5m':'candle5m','15m':'candle15m','30m':'candle30m','1h':'candle1H','4h':'candle4H','1d':'candle1D','1w':'candle1W'};
     ws=new WebSocket('wss://wseea.okx.com/ws/v5/business');
     ws.onopen=()=>{attempt=0;lastMessageAt=Date.now();if(!dead)ws?.send(JSON.stringify({op:'subscribe',args:[{channel:okxInterval[interval]||'candle15m',instId:symbol}]}))};
     ws.onmessage=e=>{
      lastMessageAt=Date.now();
      if(e.data==='pong'){if(pongTimeout)window.clearTimeout(pongTimeout);pongTimeout=undefined;return}
      try{
       const payload=JSON.parse(e.data);
       if(payload?.event||payload?.arg?.channel?.indexOf('candle')!==0||!Array.isArray(payload?.data))return;
       const rows=payload.data.map((row:any)=>{
        if(!Array.isArray(row)||row.length<9)return null;
        const time=Number(row[0]),open=Number(row[1]),high=Number(row[2]),low=Number(row[3]),close=Number(row[4]),volume=Number(market==='FUTURES'?row[6]:row[5]),confirm=String(row[8]);
        if(![time,open,high,low,close,volume].every(Number.isFinite)||!Number.isSafeInteger(time)||time<=0||open<=0||high<Math.max(open,close,low)||low>Math.min(open,close)||volume<0||!['0','1'].includes(confirm))return null;
        return {time,open,high,low,close,volume};
       }).filter((row:Candle|null):row is Candle=>row!==null);
       if(!rows.length)return;
       setCandles(prev=>{const next=prev.slice();for(const candle of rows){const i=next.findIndex(x=>x.time===candle.time);if(i>=0)next[i]=candle;else next.push(candle)}return next.sort((a,b)=>a.time-b.time).slice(-180)});
       const last=rows[rows.length-1];setTicker({price:last.close,high:last.high,low:last.low,volume:last.volume});setLastUpdate(Date.now());setFeed('LIVE');setError('');
      }catch{}
     };
    }else{
     const stream=symbol.toLowerCase(),base=market==='SPOT'?'wss://stream.binance.com:9443/ws/':'wss://fstream.binance.com/ws/';
     ws=new WebSocket(base+stream+'@kline_'+interval);
     ws.onopen=()=>{attempt=0;if(!dead)setFeed('LIVE')};
     ws.onmessage=e=>{try{const p=JSON.parse(e.data),k=p.k;if(!k)return;const candle:Candle={time:Number(k.t),open:Number(k.o),high:Number(k.h),low:Number(k.l),close:Number(k.c),volume:Number(k.v),trades:Number(k.n)};if(![candle.time,candle.open,candle.high,candle.low,candle.close,candle.volume].every(Number.isFinite))return;setCandles(prev=>{const next=prev.slice(),i=next.findIndex(x=>x.time===candle.time);if(i>=0)next[i]=candle;else next.push(candle);return next.slice(-180)});setTicker({price:candle.close,high:candle.high,low:candle.low,volume:candle.volume});setLastUpdate(Date.now())}catch{}};
    }
    ws.onerror=()=>{if(!dead)setFeed('REST')};ws.onclose=()=>schedule();
   }catch{schedule()}
  };
  connect();
  const heartbeat=window.setInterval(()=>{
   if(ws?.readyState!==WebSocket.OPEN)return;
   try{
    if(exchange==='OKX'){
     if(Date.now()-lastMessageAt>=20000&&!pongTimeout){
      ws.send('ping');
      pongTimeout=window.setTimeout(()=>{pongTimeout=undefined;if(!dead&&ws?.readyState===WebSocket.OPEN)ws.close()},8000);
     }
    }else ws.send(JSON.stringify(exchange==='BYBIT'?{op:'ping'}:{ping:Date.now()}));
   }catch{if(exchange==='OKX')ws?.close()}
  },5000);
  return()=>{dead=true;window.clearInterval(heartbeat);if(retry)window.clearTimeout(retry);if(pongTimeout)window.clearTimeout(pongTimeout);ws?.close()};
 },[market,exchange,symbol,interval]);
 useEffect(()=>{
  if(exchange==='BINANCE'||feed==='LIVE')return;
  let active=true;
  const refresh=async()=>{
   try{
    const endpoint=exchange==='OKX'?'/api/okx-klines':exchange==='BYBIT'?'/api/bybit-klines':'/api/toobit-klines';
    const response=await fetch(endpoint+'?symbol='+encodeURIComponent(symbol)+'&interval='+encodeURIComponent(interval)+'&market='+market+'&limit=180',{cache:'no-store'});
    const data=await response.json();
    if(!response.ok||data.dataValid!==true||!Array.isArray(data.candles))throw new Error(data.error||exchange+' REST feed unavailable');
    const rows=data.candles.map((row:any)=>({time:Number(row.time),open:Number(row.open),high:Number(row.high),low:Number(row.low),close:Number(row.close),volume:Number(row.volume),trades:Number(row.trades)})).filter((row:Candle)=>[row.time,row.open,row.high,row.low,row.close,row.volume].every(Number.isFinite));
    if(active&&rows.length){setCandles(rows.slice(-180));const last=rows[rows.length-1];setTicker({price:last.close,high:last.high,low:last.low,volume:last.volume});setLastUpdate(Date.now());setError('');}
   }catch(e){if(active)setError(e instanceof Error?e.message:exchange+' market data unavailable');}
  };
  refresh();const timer=window.setInterval(refresh,10000);
  return()=>{active=false;window.clearInterval(timer)};
 },[exchange,market,symbol,interval,feed]);
 useEffect(()=>{let active=true;setBook(null);setBookError('');const load=async()=>{try{const r=await fetch((exchange==='OKX'?'/api/okx-orderbook':exchange==='BYBIT'?'/api/bybit-orderbook':exchange==='TOOBIT'?'/api/toobit-orderbook':market==='SPOT'?'/api/spot-orderbook':'/api/orderbook')+'?symbol='+encodeURIComponent(symbol)+'&market='+market+'&limit=20',{cache:'no-store'});const d=await r.json();if(!r.ok||d.dataValid!==true)throw new Error(d.error||'Order book unavailable');if(active){setBook(d);setBookError('')}}catch(e){if(active)setBookError(e instanceof Error?e.message:'Order book unavailable')}};load();const id=window.setInterval(load,3000);return()=>{active=false;window.clearInterval(id)}},[market,exchange,symbol]);
 useEffect(()=>{
  if(market!=='FUTURES'){setMetrics(null);setMetricsError('Derivatives metrics are available for Futures only.');return}
  let active=true;
  const load=async()=>{
   try{
    const query=new URLSearchParams({exchange,symbol});
    const response=await fetch('/api/futures-metrics?'+query.toString(),{cache:'no-store'});
    const data=await response.json();
    if(!response.ok||data.dataValid!==true)throw new Error(data.error||'Futures metrics unavailable');
    if(active){setMetrics(data as FuturesMetrics);setMetricsError('')}
   }catch(error){if(active)setMetricsError(error instanceof Error?error.message:'Futures metrics unavailable')}
  };
  setMetrics(null);load();const timer=window.setInterval(load,30000);
  return()=>{active=false;window.clearInterval(timer)}
 },[market,exchange,symbol]);
 useEffect(()=>{
  let active=true;const exchanges=['BINANCE','TOOBIT','BYBIT','OKX'] as const;
  const refresh=async()=>{
   const results=await Promise.all(exchanges.map(async ex=>{
    try{
     const response=await fetch('/api/exchange-markets?type='+market+'&exchange='+ex,{cache:'no-store'}),data=await response.json();
     if(!response.ok||data.dataValid!==true||!Array.isArray(data.markets))throw new Error(ex+' unavailable');
     const fetchedAt=Date.parse(String(data.fetchedAt||''));if(!Number.isFinite(fetchedAt))throw new Error(ex+' timestamp missing');
     return data.markets.map((row:any):CrossQuote|null=>{
      const price=Number(row.price),volume24h=Number(row.volume24h),change24h=Number(row.change24h),base=baseAssetLabel(String(row.baseAsset||row.name||row.symbol||'')).toUpperCase(),quoteSymbol=String(row.symbol||'');
      if(!base||!quoteSymbol||!Number.isFinite(price)||price<=0||!Number.isFinite(volume24h)||volume24h<0||!Number.isFinite(change24h))return null;
      return {exchange:ex,symbol:quoteSymbol,base,price,volume24h,change24h,fetchedAt,source:String(row.source||ex)};
     }).filter((row:CrossQuote|null):row is CrossQuote=>row!==null);
    }catch{return [] as CrossQuote[]}
   }));
   if(!active)return;const merged=results.flat();setCrossQuotes(merged);
   const available=new Set(merged.map(x=>x.exchange));setCrossStatus(available.size===4?'4 exchanges responding':available.size+' / 4 exchanges responding');
  };
  refresh();const timer=window.setInterval(refresh,15000);return()=>{active=false;window.clearInterval(timer)};
 },[market]);
 useEffect(()=>{
  let active=true,loading=false;const base=baseAssetLabel(symbol).toUpperCase();
  const refresh=async()=>{
   if(loading||!active)return;loading=true;
   const selected=crossQuotes.filter(q=>q.base===base);
   const results=await Promise.all(selected.map(async q=>{
    try{
     const endpoint=q.exchange==='BINANCE'?(market==='SPOT'?'/api/spot-orderbook':'/api/orderbook'):q.exchange==='TOOBIT'?'/api/toobit-orderbook':q.exchange==='BYBIT'?'/api/bybit-orderbook':'/api/okx-orderbook';
     const response=await fetch(endpoint+'?market='+market+'&symbol='+encodeURIComponent(q.symbol)+'&limit=20',{cache:'no-store'});
     const data=await response.json();
     if(!response.ok||data.dataValid!==true||data.marketType!==market||!Array.isArray(data.bids)||!Array.isArray(data.asks)||!data.bids.length||!data.asks.length)throw new Error('Invalid or mismatched-market order book');
     const bid=Number(data.bids[0].price),ask=Number(data.asks[0].price),bidQty=Number(data.bids[0].quantity),askQty=Number(data.asks[0].quantity),fetchedAt=Date.parse(String(data.fetchedAt||''));
     const latencyMs=Number(data.latencyMs);
     if(![bid,ask,bidQty,askQty,fetchedAt,latencyMs].every(Number.isFinite)||bid<=0||ask<=bid||bidQty<=0||askQty<=0||latencyMs<0||fetchedAt>Date.now()+5000||Date.now()-fetchedAt>15000)throw new Error('Stale, crossed or malformed order book');
     return {exchange:q.exchange,symbol:q.symbol,bid,ask,bidQty,askQty,fetchedAt,latencyMs} as CrossBook;
    }catch{return null}
   }));
   if(active){const valid=results.filter((x):x is CrossBook=>x!==null);setCrossBooks(valid);
    setBookCompareStatus(valid.length+' fresh valid order books · '+market);}
   loading=false;
  };
  if(crossQuotes.length)refresh();else{setCrossBooks([]);setBookCompareStatus('Waiting for market catalogue…')}
  const timer=window.setInterval(refresh,10000);
  return()=>{active=false;window.clearInterval(timer)};
 },[crossQuotes,symbol,market]);
 const executableComparison=useMemo(()=>{
  const fresh=crossBooks.filter(b=>Date.now()-b.fetchedAt<=15000);
  if(fresh.length<2)return {books:fresh,buy:null,sell:null,edgeBps:null};
  const buy=[...fresh].sort((a,b)=>a.ask-b.ask)[0],sell=[...fresh].sort((a,b)=>b.bid-a.bid)[0];
  const edgeBps=buy.ask>0?(sell.bid-buy.ask)/buy.ask*10000:null;
  return {books:fresh,buy,sell,edgeBps};
 },[crossBooks]);
 const comparison=useMemo(()=>{
  const base=baseAssetLabel(symbol).toUpperCase(),rows=crossQuotes.filter(q=>q.base===base).sort((a,b)=>a.price-b.price),fresh=rows.filter(q=>Date.now()-q.fetchedAt<=45000&&q.fetchedAt<=Date.now()+5000);
  if(fresh.length<2)return {rows,spreadBps:null,bestBuy:null,bestSell:null};
  const low=fresh[0],high=fresh[fresh.length-1],mid=(low.price+high.price)/2;
  return {rows,spreadBps:mid>0?(high.price-low.price)/mid*10000:null,bestBuy:low,bestSell:high};
 },[crossQuotes,symbol]);
 const current=assets.find(x=>x.symbol===symbol) as any;
 const livePrice=ticker?.price||prices[symbol]||current?.price;
 const change=Number(current?.change24h||0);
 const chart=useMemo(()=>{
  if(!candles.length)return null;const width=1100,height=430,left=18,right=82,top=18,bottom=showVolume?92:28;
  const max=Math.max(...candles.map(c=>c.high)),min=Math.min(...candles.map(c=>c.low)),range=Math.max(max-min,Math.abs(max)*0.00001);
  const plotH=height-top-bottom,step=(width-left-right)/candles.length,y=(v:number)=>top+(max-v)/range*plotH;
  const maxVol=Math.max(...candles.map(c=>c.volume),1);
  const sma=candles.map((_,i)=>i>=19?candles.slice(i-19,i+1).reduce((a,c)=>a+c.close,0)/20:null);
  return{width,height,left,right,top,bottom,plotH,step,y,max,min,maxVol,sma};
 },[candles,showVolume]);
 const filtered=useMemo(()=>assets.filter(a=>a.symbol.toLowerCase().includes(search.toLowerCase())||a.name.toLowerCase().includes(search.toLowerCase())).filter(a=>selectedTab==='ALL'||(selectedTab==='GAINERS'?a.change24h>0:a.change24h<0)).sort((a,b)=>Math.abs(b.change24h)-Math.abs(a.change24h)),[assets,search,selectedTab]);
 const picked=assets.find(a=>a.symbol===symbol)||assets[0];
 return <main className={styles.page}>
  <header className={styles.top}><a className={styles.brand} href="/">DRO<span>/</span>MARKETS</a><nav><a href="/">Overview</a><a href="/dro">DRO Intelligence</a><a href="/demo-trading">Demo Trading</a><a href="/wallet">Wallet</a></nav><div className={styles.liveBadge}><i/> {feed==='LIVE'?'LIVE MARKET':'MARKET FEED'}</div></header>
  <section className={styles.heading}><div><div className={styles.eyebrow}>DRO ADVANCED MARKET TERMINAL</div><h1>Crypto <em>Markets</em></h1><p>Full validated USDT-quoted Spot and perpetual Futures catalogues from the selected exchange.</p></div><div className={styles.source}>DATA SOURCE <b>{exchange} {market==='SPOT'?'SPOT':exchange==='BINANCE'?'USD-M FUTURES':exchange==='OKX'?'USDT LINEAR SWAP':'USDT-M PERPETUAL'}</b><small>{assets.length.toLocaleString()} validated USDT markets</small><small>{feed} · {lastUpdate?new Date(lastUpdate).toLocaleTimeString():'Waiting for tick'}</small></div></section>
  <section className={styles.marketSwitch}><button className={market==='SPOT'?styles.active:''} onClick={()=>setMarket('SPOT')}>SPOT <small>Cash market</small></button><button className={market==='FUTURES'?styles.active:''} onClick={()=>setMarket('FUTURES')}>FUTURES <small>Perpetual contracts</small></button><select aria-label="Exchange" value={exchange} onChange={e=>{setExchange(e.target.value as 'BINANCE'|'TOOBIT'|'BYBIT'|'OKX');setBook(null);setTicker(null)}} style={{background:'#101a28',color:'#e6edf7',border:'1px solid #2b3b50',borderRadius:8,padding:'9px 12px',fontWeight:700}}><option value="BINANCE">BINANCE</option><option value="TOOBIT">TOOBIT</option><option value="BYBIT">BYBIT</option><option value="OKX">OKX</option></select><span>Futures is the primary market · Spot is complementary</span></section>
  <section className={styles.stats}>
   <div><small>SELECTED ASSET</small><b>{baseAssetLabel(symbol)} / USDT</b><span>{market} MARKET</span></div>
   <div><small>LAST PRICE</small><b>{livePrice?money(livePrice):'—'}</b><span className={change>=0?styles.up:styles.down}>{percent(change)} 24H</span></div>
   <div><small>24H HIGH</small><b>{picked?.high24h?money(picked.high24h):'—'}</b><span>Exchange snapshot</span></div>
   <div><small>24H LOW</small><b>{picked?.low24h?money(picked.low24h):'—'}</b><span>Exchange snapshot</span></div>
   <div><small>24H VOLUME</small><b>{picked?.volume24h?money(picked.volume24h):'—'}</b><span>Quote volume</span></div>
  </section>
  <div className={styles.layout}>
   <section className={styles.chartPanel}>
    <div className={styles.chartHead}><div><b>{baseAssetLabel(symbol)} / USDT</b><span>{market} · {interval} · {feed}</span></div><div className={styles.chartPrice}>{livePrice?money(livePrice):'—'} <small className={change>=0?styles.up:styles.down}>{percent(change)}</small></div></div>
    <div className={styles.toolbar}><div>{intervals.map(v=><button key={v} onClick={()=>setInterval(v)} className={interval===v?styles.activeTool:''}>{v}</button>)}</div><div><button onClick={()=>setShowSma(v=>!v)} className={showSma?styles.activeTool:''}>SMA 20</button><button onClick={()=>setShowVolume(v=>!v)} className={showVolume?styles.activeTool:''}>Volume</button><button onClick={loadCandles}>↻ Refresh</button></div></div>
    <div className={styles.plot}>{chart?<svg viewBox={`0 0 ${chart.width} ${chart.height}`} role="img" aria-label="Live candlestick chart">
      {[0,1,2,3,4].map(i=>{const y=chart.top+i*chart.plotH/4;return <g key={i}><line x1={chart.left} x2={chart.width-chart.right} y1={y} y2={y} className={styles.grid}/><text x={chart.width-chart.right+8} y={y+4}>{fmt(chart.max-(chart.max-chart.min)*i/4)}</text></g>})}
      {candles.map((c,i)=>{const x=chart.left+i*chart.step+chart.step/2,up=c.close>=c.open,top=chart.y(Math.max(c.open,c.close)),bot=chart.y(Math.min(c.open,c.close)),w=Math.max(2,chart.step*.62);return <g key={c.time} className={up?styles.green:styles.red}><line x1={x} x2={x} y1={chart.y(c.high)} y2={chart.y(c.low)}/><rect x={x-w/2} y={top} width={w} height={Math.max(1,bot-top)}/></g>})}
      {showSma?<polyline points={chart.sma.map((v,i)=>v===null?'':(chart.left+i*chart.step+chart.step/2)+','+chart.y(v)).filter(Boolean).join(' ')} className={styles.sma}/>:null}
      {showVolume?candles.map((c,i)=>{const x=chart.left+i*chart.step+chart.step/2,h=c.volume/chart.maxVol*52;return <rect key={'v'+c.time} x={x-chart.step*.3} y={chart.height-64-h} width={Math.max(1,chart.step*.6)} height={h} className={c.close>=c.open?styles.volGreen:styles.volRed}/>}):null}
     </svg>:<div className={styles.chartMessage}>{loading?'Loading validated OHLC candles…':error||'Chart data unavailable'}</div>}</div>
    <div className={styles.chartFoot}><span>OHLC · {candles.length} candles · {exchange==='TOOBIT'?'Toobit':exchange==='BYBIT'?'Bybit V5':exchange==='OKX'?'OKX V5':market==='SPOT'?'Binance Spot':'Binance USD-M Futures'}</span><span>{error?'DATA DEGRADED':feed==='LIVE'?'WEBSOCKET LIVE':'REST / RECONNECTING'}</span></div>
    <div className={styles.chartTools}><b>CHART TOOLS</b><span>Crosshair-ready candles</span><span>20-period SMA</span><span>Volume histogram</span><span>Multiple timeframes</span><span>Live candle updates</span></div>
   </section>
   <aside className={styles.orderPanel}><div className={styles.panelTitle}>MARKET WATCH <small>{filtered.length.toLocaleString()} / {assets.length.toLocaleString()} PAIRS</small></div><input value={search} onChange={e=>setSearch(e.target.value)} placeholder="Search asset…"/><div className={styles.filters}>{(['ALL','GAINERS','LOSERS'] as const).map(x=><button key={x} onClick={()=>setSelectedTab(x)} className={selectedTab===x?styles.activeTool:''}>{x}</button>)}</div><div className={styles.assetList}>{filtered.map(a=>{const s=a.symbol;const p=prices[s]||a.price;return <button key={s} onClick={()=>setSymbol(s)} className={symbol===s?styles.selectedAsset:''}><span><b>{baseAssetLabel(s)}</b><small>{a.name}</small></span><span><b>{money(p)}</b><small className={a.change24h>=0?styles.up:styles.down}>{percent(a.change24h)}</small></span></button>})}</div></aside>
  </div>
  <section className={styles.crossExchangePanel}>
   <div className={styles.panelTitle}>CROSS-EXCHANGE COMPARISON <small>{crossStatus} · {market} / USDT</small></div>
   <div className={styles.crossSummary}>
    <div><small>LOWEST QUOTE</small><b>{comparison.bestBuy?comparison.bestBuy.exchange+' · '+money(comparison.bestBuy.price):'—'}</b></div>
    <div><small>HIGHEST QUOTE</small><b>{comparison.bestSell?comparison.bestSell.exchange+' · '+money(comparison.bestSell.price):'—'}</b></div>
    <div><small>GROSS PRICE SPREAD</small><b>{comparison.spreadBps===null?'—':comparison.spreadBps.toFixed(2)+' bps'}</b></div>
   </div>
   {comparison.rows.length?<div className={styles.crossTable}>
    <div><span>EXCHANGE</span><span>LAST PRICE</span><span>24H CHANGE</span><span>QUOTE VOLUME</span><span>DATA AGE</span></div>
    {comparison.rows.map(q=>{const age=Math.max(0,Date.now()-q.fetchedAt),stale=age>45000;return <div key={q.exchange}><span>{q.exchange}<small>{q.source}</small></span><b>{money(q.price)}</b><span className={q.change24h>=0?styles.up:styles.down}>{percent(q.change24h)}</span><span>{money(q.volume24h)}</span><span className={stale?styles.down:styles.up}>{Math.round(age/1000)}s {stale?'STALE':'FRESH'}</span></div>})}
   </div>:<div className={styles.bookEmpty}>برای این دارایی هنوز حداقل دو منبع معتبر و هم‌نوع پاسخ نداده‌اند.</div>}
   <div className={styles.bookPanelSubhead}>TOP OF BOOK · {bookCompareStatus}</div>
   {executableComparison.books.length?<div className={styles.crossTable}>
    <div><span>EXCHANGE</span><span>BEST BID</span><span>BID SIZE</span><span>BEST ASK</span><span>ASK SIZE</span></div>
    {executableComparison.books.map(b=><div key={'book-'+b.exchange}><span>{b.exchange}<small>{b.symbol} · {b.latencyMs} ms</small></span><b className={styles.up}>{money(b.bid)}</b><span>{fmt(b.bidQty)}</span><b className={styles.down}>{money(b.ask)}</b><span>{fmt(b.askQty)}</span></div>)}
   </div>:<div className={styles.bookEmpty}>{bookCompareStatus} · At least two fresh valid order books are required.</div>}
   <div className={styles.crossSummary}>
    <div><small>CHEAPEST ASK · BUY SIDE</small><b>{executableComparison.buy?executableComparison.buy.exchange+' · '+money(executableComparison.buy.ask):'—'}</b></div>
    <div><small>HIGHEST BID · SELL SIDE</small><b>{executableComparison.sell?executableComparison.sell.exchange+' · '+money(executableComparison.sell.bid):'—'}</b></div>
    <div><small>GROSS TOP-OF-BOOK EDGE</small><b className={executableComparison.edgeBps!==null&&executableComparison.edgeBps>0?styles.up:styles.down}>{executableComparison.edgeBps===null?'—':executableComparison.edgeBps.toFixed(2)+' bps'}</b></div>
   </div>
   <p className={styles.crossNote}>مقایسه فقط بین {market==='SPOT'?'بازارهای نقدی':'قراردادهای پرپچوال خطی USDT'} انجام می‌شود. اختلاف نمایش‌داده‌شده خام است؛ کارمزد، لغزش، عمق قابل‌اجرا، محدودیت انتقال و ریسک اجرای هم‌زمان کسر نشده‌اند و سود آربیتراژ محسوب نمی‌شود.</p>
  </section>
  <section className={styles.orderBookPanel}>
   <div className={styles.panelTitle}>{market} ORDER BOOK <small>{book?.dataValid?'VALIDATED SNAPSHOT':'AWAITING DATA'}</small></div>
   {book?.dataValid? <>
    <div className={styles.depthSummary}><span>BUY DEPTH <b className={styles.up}>{money(book.buyValue)}</b></span><span>SELL DEPTH <b className={styles.down}>{money(book.sellValue)}</b></span><span>IMBALANCE <b className={book.imbalance>=0?styles.up:styles.down}>{percent(book.imbalance)}</b></span></div>
    <div className={styles.depthBar}><i style={{width:`${Math.max(0,Math.min(100,book.buyPct))}%`}}/></div>
    <div className={styles.depthRows}>
     <div><span>PRICE (USDT)</span><span>QUANTITY</span><span>NOTIONAL</span></div>
     {book.asks.slice(0,10).reverse().map((level,i)=><div key={`ask-${i}`} className={styles.down}><span>{fmt(level.price)}</span><span>{fmt(level.quantity)}</span><span>{money(level.value)}</span></div>)}
     <div className={styles.depthMid}><span>{fmt((book.asks[0]?.price+book.bids[0]?.price)/2)}</span><small>MID PRICE · SPREAD {fmt(book.asks[0]?.price-book.bids[0]?.price)}</small></div>
     {book.bids.slice(0,10).map((level,i)=><div key={`bid-${i}`} className={styles.up}><span>{fmt(level.price)}</span><span>{fmt(level.quantity)}</span><span>{money(level.value)}</span></div>)}
    </div>
    <div className={styles.bookFoot}>{exchange} {market==='SPOT'?'Spot':'Perpetual Futures'} · {book.symbol} · refreshed every 3 seconds · {book.latencyMs} ms provider latency · {new Date(book.fetchedAt).toLocaleTimeString()}</div>
   </> : <div className={styles.bookEmpty}>{bookError||'Loading validated order book snapshot…'}</div>}
  </section>
  <section className={styles.orderBookPanel}>
   <div className={styles.panelTitle}>FUTURES DERIVATIVES METRICS <small>{market==='FUTURES'?(metrics?.dataValid?'VALIDATED SNAPSHOT':'UPDATING'):'FUTURES ONLY'}</small></div>
   {market==='FUTURES'&&metrics?.dataValid? <div className={styles.stats}>
    <div><small>MARK PRICE</small><b>{money(metrics.markPrice)}</b><span>{metrics.exchange} mark</span></div>
    <div><small>INDEX PRICE</small><b>{metrics.indexPrice===null?'—':money(metrics.indexPrice)}</b><span>Index reference</span></div>
    <div><small>FUNDING RATE</small><b className={metrics.fundingRate>=0?styles.up:styles.down}>{(metrics.fundingRate*100).toFixed(4)}%</b><span>Current funding</span></div>
    <div><small>NEXT FUNDING</small><b>{metrics.nextFundingTime?new Date(metrics.nextFundingTime).toLocaleTimeString():'—'}</b><span>{metrics.nextFundingTime?new Date(metrics.nextFundingTime).toLocaleDateString():'Not supplied'}</span></div>
    <div><small>OPEN INTEREST</small><b>{fmt(metrics.openInterest)}</b><span>Base / contract units</span></div>
    {metrics.exchange==='BYBIT'?<div><small>LONG / SHORT ACCOUNTS</small><b>{metrics.longAccountRatio!==null&&metrics.longAccountRatio!==undefined&&metrics.shortAccountRatio!==null&&metrics.shortAccountRatio!==undefined?(metrics.longAccountRatio*100).toFixed(1)+'% / '+(metrics.shortAccountRatio*100).toFixed(1)+'%':'—'}</b><span>{metrics.longShortRatio!==null&&metrics.longShortRatio!==undefined?'L/S ratio '+metrics.longShortRatio.toFixed(3)+' · '+(metrics.longShortUpdatedAt?new Date(metrics.longShortUpdatedAt).toLocaleTimeString():''):'Bybit 5-minute account ratio unavailable'}</span></div>:null}
   </div>:<div className={styles.bookEmpty}>{market==='SPOT'?'Switch to Futures to view mark price, funding and open interest.':metricsError||'Loading validated Futures metrics…'}</div>}
   {metrics?.dataValid?<div className={styles.bookFoot}>{metrics.exchange} · {metrics.symbol} · updated {new Date(metrics.fetchedAt).toLocaleTimeString()}</div>:null}
  </section>
  <section className={styles.bottomGrid}><article><small>MARKET DATA INTEGRITY</small><b>{error?'DEGRADED / CHECK SOURCE':'VALIDATED EXCHANGE FEED'}</b><p>Only exchange-returned prices and validated OHLC rows are displayed. No synthetic prices or candles are generated.</p></article><article><small>SPOT VS FUTURES</small><b>{market==='FUTURES'?'USDⓈ-M PERPETUAL':'SPOT / CASH'}</b><p>Switching exchange and market changes the provider-specific candle endpoint; Binance, Toobit, Bybit and OKX use public WebSocket candle updates with validated REST fallback. Trading execution is not triggered from this chart page.</p></article><article><small>DRO INTEGRATION</small><b>ANALYSIS-READY MARKET CONTEXT</b><p>This page is a market terminal. DRO signal generation and order execution remain separate safety-controlled workflows.</p></article></section>
  <footer>© DRO ADVANCED MARKET INTELLIGENCE · REAL-TIME DATA PROVIDED BY {exchange} PUBLIC MARKET FEEDS</footer>
 </main>
}