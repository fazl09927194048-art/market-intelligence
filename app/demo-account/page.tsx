'use client';

import React, { useCallback, useEffect, useMemo, useState } from 'react';

type LedgerRow = { id: string; type: string; amount: number; balanceAfter: number; description: string; createdAt: string };
type Wallet = { currency: string; balance: number; totalFunded: number; nextFundingAt: string; weeklyFunding: number; fundingIntervalDays: number; mode: string };
type WalletResponse = { ok: boolean; account?: Wallet; ledger?: LedgerRow[]; error?: string };

const money = (value: number) => new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 2 }).format(value);
const dateTime = (value: string) => new Intl.DateTimeFormat('fa-IR', { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(value));

export default function DemoAccountPage() {
  const [account, setAccount] = useState<Wallet | null>(null);
  const [ledger, setLedger] = useState<LedgerRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [now, setNow] = useState(Date.now());

  const refresh = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const response = await fetch('/api/demo-account', { cache: 'no-store' });
      const data = await response.json() as WalletResponse;
      if (!response.ok || !data.ok || !data.account) throw new Error(data.error || 'دریافت حساب آزمایشی ناموفق بود.');
      setAccount(data.account);
      setLedger(data.ledger || []);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'خطای ارتباط با سرور');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void refresh(); }, [refresh]);
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);

  const remaining = useMemo(() => {
    if (!account) return '—';
    const ms = Math.max(0, new Date(account.nextFundingAt).getTime() - now);
    const days = Math.floor(ms / 86400000);
    const hours = Math.floor((ms % 86400000) / 3600000);
    const minutes = Math.floor((ms % 3600000) / 60000);
    const seconds = Math.floor((ms % 60000) / 1000);
    return `${days} روز · ${hours.toString().padStart(2, '0')}:${minutes.toString().padStart(2, '0')}:${seconds.toString().padStart(2, '0')}`;
  }, [account, now]);

  const styles: Record<string, React.CSSProperties> = {
    card: { background: '#171d20', border: '1px solid #29363a', borderRadius: 18, padding: 18 },
    muted: { color: '#91a0a5', fontSize: 12 },
    button: { border: '1px solid #3b5550', background: '#18332a', color: '#c4f6d7', borderRadius: 11, padding: '10px 14px', cursor: 'pointer', fontWeight: 700 }
  };

  return <main className="droDemoAccountPage" dir="rtl" style={{ minHeight: '100dvh', background: 'radial-gradient(ellipse at 85% 0%, #142d27 0, #0b1115 42%, #090d10 100%)', color: '#edf4f2', fontFamily: 'Tahoma,Arial,sans-serif', padding: '22px clamp(14px,4vw,48px) 60px' }}>
    <style jsx global>{'body{margin:0;background:#090d10}*{box-sizing:border-box}a{color:inherit;text-decoration:none}'}</style>
    <div style={{ maxWidth: 1180, margin: '0 auto' }}>
      <header style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 14, flexWrap: 'wrap', marginBottom: 28 }}>
        <div>
          <a href="/" style={{ color: '#9ab4aa', fontSize: 12 }}>← بازگشت به داشبورد DRO</a>
          <h1 style={{ fontSize: 'clamp(25px,4vw,36px)', margin: '12px 0 5px', letterSpacing: '-1px' }}>حساب آزمایشی هفتگی DRO</h1>
          <div style={styles.muted}>کیف پول مجازی مستقل برای ارزیابی عملکرد موتور معاملاتی</div>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <span style={{ border: '1px solid #315c49', background: '#10251b', color: '#a9efc2', padding: '7px 11px', borderRadius: 30, fontSize: 11 }}>● DEMO · پول واقعی نیست</span>
          <button onClick={() => void refresh()} style={styles.button} disabled={loading}>{loading ? 'در حال بروزرسانی…' : '↻ بروزرسانی'}</button>
        </div>
      </header>

      {error && <div role="alert" style={{ ...styles.card, borderColor: '#713d3d', color: '#ffc0c0', marginBottom: 18 }}>{error} <button onClick={() => void refresh()} style={{ ...styles.button, marginRight: 10 }}>تلاش دوباره</button></div>}

      <section style={{ ...styles.card, padding: 'clamp(20px,4vw,34px)', background: 'linear-gradient(120deg,#142c24,#172126 70%)', borderColor: '#315244', marginBottom: 16 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', gap: 18, flexWrap: 'wrap', alignItems: 'flex-start' }}>
          <div>
            <div style={{ color: '#a8c8b7', fontSize: 13, marginBottom: 10 }}>موجودی فعلی حساب</div>
            <div style={{ fontSize: 'clamp(38px,7vw,62px)', fontWeight: 800, letterSpacing: '-2px', direction: 'ltr', textAlign: 'right' }}>{loading && !account ? '—' : money(account?.balance || 0)}</div>
            <div style={{ ...styles.muted, marginTop: 10 }}>موجودی فعلاً شارژهای هفتگی را نشان می‌دهد؛ اتصال سود و زیان معاملات Paper در مرحله بعد انجام می‌شود.</div>
          </div>
          <div style={{ textAlign: 'left', minWidth: 170 }}>
            <div style={styles.muted}>شارژ دوره‌ای</div>
            <div style={{ color: '#baf2ce', fontSize: 26, fontWeight: 800, direction: 'ltr' }}>{money(account?.weeklyFunding || 1000)}</div>
            <div style={styles.muted}>هر ۷ روز</div>
          </div>
        </div>
        <div style={{ height: 1, background: '#345044', margin: '24px 0 18px' }}/>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(170px,1fr))', gap: 18 }}>
          <div><div style={styles.muted}>کل سرمایه شارژشده</div><b style={{ display: 'block', fontSize: 20, marginTop: 6, direction: 'ltr', textAlign: 'right' }}>{money(account?.totalFunded || 0)}</b></div>
          <div><div style={styles.muted}>شارژ بعدی در</div><b style={{ display: 'block', fontSize: 18, marginTop: 6, direction: 'ltr', textAlign: 'right' }}>{remaining}</b></div>
          <div><div style={styles.muted}>زمان شارژ بعدی</div><b style={{ display: 'block', fontSize: 14, marginTop: 8 }}>{account ? dateTime(account.nextFundingAt) : '—'}</b></div>
        </div>
      </section>

      <section style={{ ...styles.card, marginBottom: 18 }}>
        <div style={{ marginBottom: 12 }}><h2 style={{ fontSize: 18, margin: 0 }}>نمودار رشد موجودی</h2><div style={{ ...styles.muted, marginTop: 5 }}>بر پایه رویدادهای ثبت‌شده در دفتر کل؛ هنوز شامل PnL معاملات نیست.</div></div>
        <div style={{ height: 190, display: 'flex', alignItems: 'end', gap: 8, overflowX: 'auto', padding: '12px 4px 4px' }}>
          {[...ledger].reverse().filter(row => row.type === 'WEEKLY_FUNDING').map((row, index, rows) => {
            const values = rows.map(item => item.balanceAfter);
            const min = Math.min(0, ...values);
            const max = Math.max(1000, ...values);
            const height = Math.max(8, ((row.balanceAfter - min) / Math.max(1, max - min)) * 150);
            return <div key={row.id} title={money(row.balanceAfter)} style={{ minWidth: 42, flex: 1, height: 176, display: 'flex', flexDirection: 'column', justifyContent: 'end', alignItems: 'center', gap: 7 }}>
              <span style={{ color: '#b8e9ca', fontSize: 10, direction: 'ltr' }}>{money(row.balanceAfter)}</span>
              <div style={{ width: 'min(100%,42px)', height, minHeight: 8, borderRadius: '7px 7px 2px 2px', background: 'linear-gradient(180deg,#65d99b,#1d7550)' }}/>
              <span style={{ color: '#81918b', fontSize: 10 }}>#{index + 1}</span>
            </div>;
          })}
          {ledger.filter(row => row.type === 'WEEKLY_FUNDING').length === 0 && <span style={styles.muted}>پس از ثبت اولین شارژ، نمودار نمایش داده می‌شود.</span>}
        </div>
      </section>

      <section style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(230px,1fr))', gap: 14, marginBottom: 18 }}>
        <div style={styles.card}><div style={styles.muted}>مدل حساب</div><b style={{ display: 'block', marginTop: 8 }}>تجمعی · بدون ریست هفتگی</b><p style={{ ...styles.muted, lineHeight: 1.8, marginBottom: 0 }}>هر ۱۰۰۰ دلار به موجودی قبلی اضافه می‌شود؛ سود و زیان ثبت‌شده پاک نمی‌شود.</p></div>
        <div style={styles.card}><div style={styles.muted}>بازار هدف</div><b style={{ display: 'block', marginTop: 8 }}>USDT-M Futures</b><p style={{ ...styles.muted, lineHeight: 1.8, marginBottom: 0 }}>حالت آزمایشی است و هیچ سفارش واقعی به صرافی ارسال نمی‌شود.</p></div>
        <div style={styles.card}><div style={styles.muted}>وضعیت اتصال</div><b style={{ display: 'block', marginTop: 8, color: '#baf2ce' }}>کیف پول مجازی مستقل</b><p style={{ ...styles.muted, lineHeight: 1.8, marginBottom: 0 }}>ثبت شارژها در پایگاه داده سرور انجام می‌شود، نه فقط حافظه مرورگر.</p></div>
      </section>

      <section style={styles.card}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, marginBottom: 15 }}>
          <div><h2 style={{ fontSize: 18, margin: 0 }}>دفتر کل حساب</h2><div style={{ ...styles.muted, marginTop: 5 }}>آخرین رویدادهای واریز و تغییر موجودی</div></div>
          <span style={styles.muted}>{ledger.length} رویداد</span>
        </div>
        {ledger.length === 0 ? <p style={styles.muted}>هنوز رویدادی ثبت نشده است.</p> : <div style={{ overflowX: 'auto' }}>
          <table style={{ width: '100%', borderCollapse: 'collapse', minWidth: 560, fontSize: 13 }}>
            <thead><tr style={{ color: '#8fa19b', textAlign: 'right' }}>{['نوع رویداد','شرح','مبلغ','موجودی پس از رویداد','زمان'].map(x => <th key={x} style={{ padding: '12px 9px', borderBottom: '1px solid #2c3b3a', fontWeight: 500 }}>{x}</th>)}</tr></thead>
            <tbody>{ledger.map(row => <tr key={row.id}><td style={{ padding: '13px 9px', borderBottom: '1px solid #24302f' }}><span style={{ color: '#a8eac0' }}>● شارژ هفتگی</span></td><td style={{ padding: '13px 9px', borderBottom: '1px solid #24302f', color: '#b7c2bf' }}>{row.description}</td><td style={{ padding: '13px 9px', borderBottom: '1px solid #24302f', direction: 'ltr', textAlign: 'right', color: '#a8eac0' }}>+{money(row.amount)}</td><td style={{ padding: '13px 9px', borderBottom: '1px solid #24302f', direction: 'ltr', textAlign: 'right' }}>{money(row.balanceAfter)}</td><td style={{ padding: '13px 9px', borderBottom: '1px solid #24302f', color: '#8fa19b' }}>{dateTime(row.createdAt)}</td></tr>)}</tbody>
          </table>
        </div>}
      </section>
      <p style={{ ...styles.muted, lineHeight: 1.9, marginTop: 18 }}>نکته فنی: شارژهای سررسیدشده هنگام فراخوانی امن حساب تسویه می‌شوند؛ برای اجرای شارژ دقیق حتی در زمان بسته‌بودن صفحه، باید این endpoint به زمان‌بند سرور متصل شود. اتصال کامل ثبت PnL معاملات Paper به این کیف پول نیز مرحله بعدی است.</p>
    </div>
  </main>;
}
