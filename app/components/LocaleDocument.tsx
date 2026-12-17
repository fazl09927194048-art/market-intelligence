'use client';

import {useEffect} from 'react';

const RTL = new Set(['fa', 'ar']);
const SUPPORTED = new Set(['fa', 'en', 'ar', 'de', 'es', 'fr', 'tr', 'ru', 'zh', 'ja']);

export default function LocaleDocument() {
  useEffect(() => {
    try {
      const prefs = JSON.parse(window.localStorage.getItem('fli_settings') || '{}');
      const savedLocale = window.localStorage.getItem('market-intelligence-locale');
      const preferenceLocale = prefs?.language === 'FA' ? 'fa' : prefs?.language === 'EN' ? 'en' : '';
      const browser = (navigator.language || 'en').toLowerCase().split('-')[0];
      const candidate = preferenceLocale || savedLocale || (SUPPORTED.has(browser) ? browser : 'en');
      const locale = SUPPORTED.has(candidate) ? candidate : 'en';
      document.documentElement.lang = locale;
      document.documentElement.dir = RTL.has(locale) ? 'rtl' : 'ltr';
      document.documentElement.dataset.locale = locale;
    } catch {
      document.documentElement.lang = 'en';
      document.documentElement.dir = 'ltr';
    }
  }, []);

  return null;
}
