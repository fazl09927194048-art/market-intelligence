import { isIP } from 'node:net';

const DEFAULT_BASE_URL = 'https://api.openai.com/v1';

export function validateProviderBaseUrl(value: unknown): string {
  const raw = String(value || DEFAULT_BASE_URL).trim().replace(/\\/+$/, '');
  let url: URL;
  try { url = new URL(raw); } catch { throw new Error('Provider Base URL is invalid.'); }
  const host = url.hostname.toLowerCase().replace(/^\\[|\\]$/g, '');
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) {
    throw new Error('Provider Base URL must be a clean HTTPS URL.');
  }
  if (isIP(host) || (url.port && url.port !== '443') || host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal') || host.endsWith('.lan') || host.endsWith('.home.arpa') || host === 'metadata.google.internal') {
    throw new Error('Private, local, IP-literal, and non-standard-port provider URLs are not allowed.');
  }
  return raw;
}

export function validateProviderModel(value: unknown, fallback: string): string {
  const model = String(value || fallback).trim();
  if (!model || model.length > 120 || !/^[a-zA-Z0-9._:/-]+$/.test(model)) throw new Error('Model name is invalid.');
  return model;
}

export function validateProviderLimits(temperatureValue: unknown, maxTokensValue: unknown) {
  const temperature = Number(temperatureValue);
  const maxTokens = Math.trunc(Number(maxTokensValue));
  if (!Number.isFinite(temperature) || temperature < 0 || temperature > 1.5) throw new Error('Temperature must be between 0 and 1.5.');
  if (!Number.isFinite(maxTokens) || maxTokens < 128 || maxTokens > 8192) throw new Error('Max response tokens must be between 128 and 8192.');
  return { temperature, maxTokens };
}
