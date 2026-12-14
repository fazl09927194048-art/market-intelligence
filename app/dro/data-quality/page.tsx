'use client';

import React, { useCallback, useEffect, useState } from 'react';

type Quality = {
  ok: boolean;
  symbol: string;
  generatedAt: number;
  sourceHealth: Record<string, string>;
  coverage: {
    openInterest: { requestedStart: number; requestedEnd: number; points: number; receiptCoverageComplete: boolean };
    funding: { requestedStart: number; requestedEnd: number; events: number; receiptCoverageComplete: boolean };
    liquidations: { requestedStart: number; requestedEnd: number; observedEvents: number; completeHistoricalCoverage: false };
    candles: { priceChangePct: number; takerBuySellRatio: number; lastCloseTime: number; candlesUsed: number } | null;
  };
  evidenceObservations: Record<string, number | null>;
  warnings: string[];
  liquidationCoverage: string;
  execution: { directionalApproval: false; liveOrdersCreated: false };
};

const labels: Record<string, string> = {
  database: 'Database',
  openInterest: 'Open Interest',
  funding: 'Funding',
  liquidationStream: 'Liquidation stream',
  synchronizedPriceAndTakerFlow: 'Price + taker flow',
  openInterestAt: 'Open-interest observation',
  fundingAt: 'Funding observation',
  liquidationAt: 'Liquidation observation',
  collectorHeartbeatAt: 'Collector heartbeat',
};

function stamp(value?: number | null) {
  if (!value) return '—';
  return new Date(value).toLocaleString();
}

function stateLabel(value?: string) {
  if (value === 'AVAILABLE' || value === 'COVERED' || value === 'HEALTHY' || value === 'CONNECTED') return 'Healthy';
  if (value === 'INCOMPLETE' || value === 'STALE_OR_INCOMPLETE' || value === 'UNHEALTHY') return 'Incomplete';
  return 'Unavailable';
}

export default function DataQualityPage() {
  const [symbol, setSymbol] = useState('BTCUSDT');
  const [data, setData] = useState<Quality | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [updated, setUpdated] = useState('');

  const refresh = useCallback(async () => {
    setBusy(true);
    setError('');
    try {
      const response = await fetch('/api/dro/data-quality?symbol=' + encodeURIComponent(symbol), { cache: 'no-store' });
      const result = await response.json();
      if (!response.ok || !result.ok) throw new Error(result.error || 'Quality snapshot unavailable');
      setData(result);
      setUpdated(new Date().toLocaleTimeString());
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Quality snapshot unavailable');
      setData(null);
    } finally { setBusy(false); }
  }, [symbol]);

  useEffect(() => { void refresh(); }, [refresh]);
  useEffect(() => {
    const id = window.setInterval(() => { void refresh(); }, 60_000);
    return () => window.clearInterval(id);
  }, [refresh]);

  const healthEntries = data ? Object.entries(data.sourceHealth) : [];
  const allHealthy = healthEntries.length > 0 && healthEntries.every(([, value]) => ['AVAILABLE', 'COVERED', 'HEALTHY', 'CONNECTED'].includes(value));

  return <main style={{ minHeight: '100vh', background: '#0b0e12', color: '#edf2f7', padding: '24px', fontFamily: 'Inter,system-ui,sans-serif' }}>
    <style jsx>{`
      .wrap{max-width:1100px;margin:0 auto}.top{display:flex;justify-content:space-between;align-items:center;gap:14px;flex-wrap:wrap}
      .muted{color:#93a1b2}.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(210px,1fr));gap:12px;margin:18px 0}
      .card{background:#141a22;border:1px solid #293443;border-radius:14px;padding:16px;min-width:0}
      .value{font-size:20px;font-weight:750;margin:10px 0 4px;overflow-wrap:anywhere}
      .good{color:#74e0a1}.warn{color:#ffcb70}.bad{color:#ff8585}
      button,select{background:#1b2632;color:#edf2f7;border:1px solid #435268;border-radius:9px;padding:10px 12px}
      .row{display:flex;justify-content:space-between;gap:12px;padding:10px 0;border-bottom:1px solid #27313d}
      .warning{background:#261d12;border:1px solid #6b4c23;border-radius:10px;padding:12px;margin:8px 0;color:#ffdaa0}
      @media(max-width:600px){main{padding:14px!important}.row{display:block}.row span{display:block;margin-top:5px}}
    `}</style>
    <div className="wrap">
      <a href="/dro" style={{ color: '#9bd7ff', textDecoration: 'none' }}>← DRO Workspace</a>
      <div className="top" style={{ marginTop: 18 }}>
        <div><div className="muted" style={{ letterSpacing: 2, fontSize: 11 }}>DRO / OBSERVABILITY</div><h1 style={{ margin: '6px 0' }}>Market Data Quality</h1><p className="muted" style={{ margin: 0 }}>Evidence freshness, archive coverage and collector health — not a trade signal.</p></div>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <select value={symbol} onChange={e => setSymbol(e.target.value)} aria-label="Futures symbol">
            <option>BTCUSDT</option><option>ETHUSDT</option><option>BNBUSDT</option><option>SOLUSDT</option><option>XRPUSDT</option>
          </select>
          <button onClick={() => void refresh()} disabled={busy}>{busy ? 'Checking…' : 'Refresh'}</button>
        </div>
      </div>
      {error && <div className="warning" role="alert">{error}</div>}
      {data && <>
        <div className="grid">
          <section className="card"><div className="muted">Overall evidence status</div><div className={'value ' + (allHealthy ? 'good' : 'warn')}>{allHealthy ? 'ALL SOURCES HEALTHY' : 'CHECK REQUIRED'}</div><div className="muted">Snapshot: {stamp(data.generatedAt)}</div></section>
          <section className="card"><div className="muted">Open-interest coverage</div><div className="value">{data.coverage.openInterest.points} points</div><div className={data.coverage.openInterest.receiptCoverageComplete ? 'good' : 'warn'}>{data.coverage.openInterest.receiptCoverageComplete ? 'Receipt window complete' : 'Window incomplete'}</div></section>
          <section className="card"><div className="muted">Funding coverage</div><div className="value">{data.coverage.funding.events} events</div><div className={data.coverage.funding.receiptCoverageComplete ? 'good' : 'warn'}>{data.coverage.funding.receiptCoverageComplete ? '24h receipt window complete' : '24h window incomplete'}</div></section>
          <section className="card"><div className="muted">Liquidation observations</div><div className="value">{data.coverage.liquidations.observedEvents}</div><div className="warn">Snapshots only · not complete history</div></section>
        </div>
        <section className="card">
          <h2 style={{ marginTop: 0 }}>Source health</h2>
          {healthEntries.map(([key, value]) => <div className="row" key={key}><span>{labels[key] || key}</span><strong className={['AVAILABLE','COVERED','HEALTHY','CONNECTED'].includes(value) ? 'good' : value === 'INCOMPLETE' || value === 'UNHEALTHY' || value === 'STALE_OR_INCOMPLETE' ? 'warn' : 'bad'}>{stateLabel(value)} · {value}</strong></div>)}
        </section>
        <div className="grid">
          <section className="card"><h2 style={{ marginTop: 0 }}>Last observed evidence</h2>
            {Object.entries(data.evidenceObservations).map(([key, value]) => <div className="row" key={key}><span>{labels[key] || key}</span><strong>{stamp(value)}</strong></div>)}
          </section>
          <section className="card"><h2 style={{ marginTop: 0 }}>Synchronized candle flow</h2>
            {data.coverage.candles ? <><div className="value">{data.coverage.candles.priceChangePct.toFixed(3)}%</div><div className="muted">Price change across {data.coverage.candles.candlesUsed} closed 5m candles</div><div className="row"><span>Taker buy / sell ratio</span><strong>{data.coverage.candles.takerBuySellRatio.toFixed(3)}</strong></div><div className="row"><span>Last candle close</span><strong>{stamp(data.coverage.candles.lastCloseTime)}</strong></div></> : <div className="warn">No fresh synchronized candle-flow sample.</div>}
          </section>
        </div>
        <section className="card"><h2 style={{ marginTop: 0 }}>Data warnings</h2>
          {data.warnings.length ? data.warnings.map((warning, index) => <div className="warning" key={index}>{warning}</div>) : <div className="good">No source warnings reported for this snapshot.</div>}
        </section>
        <p className="muted" style={{ fontSize: 12, marginTop: 16 }}>Last UI refresh: {updated}. A healthy source status is not a trade approval. This page cannot create or authorize exchange orders.</p>
      </>}
      {!data && !error && <section className="card" style={{ marginTop: 20 }}>Loading persisted evidence quality…</section>}
    </div>
  </main>;
}
