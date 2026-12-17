'use client';

import { useEffect, useState } from 'react';
import SettingsPanel from './SettingsPanel';

const DEFAULT_SETTINGS = { language: 'EN', symbol: 'BTCUSDT', interval: '15m' };

export default function SettingsPage() {
  const [fa, setFa] = useState(false);
  const [symbol, setSymbol] = useState(DEFAULT_SETTINGS.symbol);
  const [interval, setIntervalValue] = useState(DEFAULT_SETTINGS.interval);

  useEffect(() => {
    try {
      const saved = JSON.parse(window.localStorage.getItem('fli_settings') || '{}');
      const language = saved.language === 'FA' ? 'FA' : saved.language === 'EN' ? 'EN' : DEFAULT_SETTINGS.language;
      setFa(language === 'FA');
      if (typeof saved.symbol === 'string' && /^[A-Z0-9]{2,20}$/.test(saved.symbol)) {
        setSymbol(saved.symbol);
      }
      if (typeof saved.interval === 'string' && /^(1m|3m|5m|15m|30m|1h|2h|4h|6h|12h|1d|1w)$/.test(saved.interval)) {
        setIntervalValue(saved.interval);
      }
    } catch {
      // Keep safe defaults when local preferences are missing or malformed.
    }
  }, []);

  const updateLanguage = (value: boolean) => {
    setFa(value);
    try {
      const saved = JSON.parse(window.localStorage.getItem('fli_settings') || '{}');
      window.localStorage.setItem('fli_settings', JSON.stringify({ ...saved, language: value ? 'FA' : 'EN' }));
    } catch {}
  };

  const updateSymbol = (value: string) => {
    setSymbol(value);
    try {
      const saved = JSON.parse(window.localStorage.getItem('fli_settings') || '{}');
      window.localStorage.setItem('fli_settings', JSON.stringify({ ...saved, symbol: value }));
    } catch {}
  };

  const updateInterval = (value: string) => {
    setIntervalValue(value);
    try {
      const saved = JSON.parse(window.localStorage.getItem('fli_settings') || '{}');
      window.localStorage.setItem('fli_settings', JSON.stringify({ ...saved, interval: value }));
    } catch {}
  };

  return (
    <SettingsPanel
      fa={fa}
      setFa={updateLanguage}
      symbol={symbol}
      setSymbol={updateSymbol}
      interval={interval}
      setIntervalValue={updateInterval}
      installEvent={null}
      install={async () => undefined}
      refresh={() => undefined}
      loading={false}
    />
  );
}
