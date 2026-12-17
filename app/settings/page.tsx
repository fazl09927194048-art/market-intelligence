'use client';

import React, { useEffect, useState } from 'react';
import SettingsPanel from './SettingsPanel';

type InstallPrompt = Event & {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed'; platform: string }>;
};

export default function SettingsPage() {
  const [fa, setFa] = useState(false);
  const [symbol, setSymbol] = useState('BTCUSDT');
  const [interval, setIntervalValue] = useState('15m');
  const [installEvent, setInstallEvent] = useState<InstallPrompt | null>(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    try {
      const prefs = JSON.parse(localStorage.getItem('fli_settings') || '{}');
      setFa(prefs.language === 'FA');
      setSymbol(prefs.symbol || 'BTCUSDT');
      setIntervalValue(prefs.interval || '15m');
    } catch {
      // Keep safe defaults when local preferences are unavailable.
    }

    const onInstallPrompt = (event: Event) => {
      event.preventDefault();
      setInstallEvent(event as InstallPrompt);
    };
    window.addEventListener('beforeinstallprompt', onInstallPrompt);
    return () => window.removeEventListener('beforeinstallprompt', onInstallPrompt);
  }, []);

  const install = async () => {
    if (!installEvent) return;
    await installEvent.prompt();
    await installEvent.userChoice;
    setInstallEvent(null);
  };

  const refresh = () => {
    setLoading(true);
    window.location.reload();
  };

  return (
    <SettingsPanel
      fa={fa}
      setFa={setFa}
      symbol={symbol}
      setSymbol={setSymbol}
      interval={interval}
      setIntervalValue={setIntervalValue}
      installEvent={installEvent}
      install={install}
      refresh={refresh}
      loading={loading}
    />
  );
}
