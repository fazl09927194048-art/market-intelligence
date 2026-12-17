import { db } from '@/lib/exchange/db';
import { isIP } from 'node:net';
import { encryptSecret, decryptSecret } from '@/lib/exchange/crypto';

export type DroAiProviderConfig = {
  apiKey: string;
  baseUrl: string;
  chatModel: string;
  visionModel: string;
  temperature: number;
  maxTokens: number;
  chatEnabled: boolean;
  visionEnabled: boolean;
  source: 'user' | 'environment' | 'none';
};

const DEFAULTS = {
  baseUrl: 'https://api.openai.com/v1',
  chatModel: 'gpt-4o-mini',
  visionModel: 'gpt-4o-mini',
  temperature: 0.3,
  maxTokens: 1400,
  chatEnabled: true,
  visionEnabled: true,
};

let schemaReady = false;
async function ensureSchema() {
  if (schemaReady) return;
  await db().query(`
    CREATE TABLE IF NOT EXISTS dro_ai_provider_settings (
      user_id TEXT PRIMARY KEY,
      encrypted_api_key TEXT,
      base_url TEXT NOT NULL DEFAULT 'https://api.openai.com/v1',
      chat_model TEXT NOT NULL DEFAULT 'gpt-4o-mini',
      vision_model TEXT NOT NULL DEFAULT 'gpt-4o-mini',
      temperature DOUBLE PRECISION NOT NULL DEFAULT 0.3,
      max_tokens INTEGER NOT NULL DEFAULT 1400,
      chat_enabled BOOLEAN NOT NULL DEFAULT TRUE,
      vision_enabled BOOLEAN NOT NULL DEFAULT TRUE,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
  schemaReady = true;
}

function safeBaseUrl(value: unknown) {
  const raw = String(value || DEFAULTS.baseUrl).trim().replace(/\/+$/, '');
  let url: URL;
  try { url = new URL(raw); } catch { throw new Error('Provider Base URL is invalid.'); }
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) {
    throw new Error('Provider Base URL must be a clean HTTPS URL.');
  }
  if (isIP(host) || (url.port && url.port !== '443') || host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal') || host.endsWith('.lan') || host.endsWith('.home.arpa') || host === 'metadata.google.internal') {
    throw new Error('Private, local, IP-literal, and non-standard-port provider URLs are not allowed.');
  }
  return raw;
}

function safeModel(value: unknown, fallback: string) {
  const model = String(value || fallback).trim();
  if (!model || model.length > 120 || !/^[a-zA-Z0-9._:/-]+$/.test(model)) throw new Error('Model name is invalid.');
  return model;
}

export async function getDroAiProviderConfig(userId: string): Promise<DroAiProviderConfig> {
  const environmentKey = process.env.DRO_CHAT_API_KEY || process.env.OPENAI_API_KEY || '';
  let rawEnvironmentEndpoint = String(process.env.DRO_CHAT_ENDPOINT || process.env.DRO_VISION_ENDPOINT || DEFAULTS.baseUrl);
  while (rawEnvironmentEndpoint.endsWith('/')) rawEnvironmentEndpoint = rawEnvironmentEndpoint.slice(0, -1);
  const environmentBase = rawEnvironmentEndpoint.endsWith('/chat/completions') ? rawEnvironmentEndpoint.slice(0, -'/chat/completions'.length) : rawEnvironmentEndpoint;
  const environmentChatModel = process.env.DRO_CHAT_MODEL || process.env.OPENAI_CHAT_MODEL || DEFAULTS.chatModel;
  const environmentVisionModel = process.env.DRO_VISION_MODEL || process.env.OPENAI_VISION_MODEL || environmentChatModel;
  const environmentConfig: DroAiProviderConfig = {
    apiKey: environmentKey,
    baseUrl: environmentBase.replace(/\/+$/, ''),
    chatModel: environmentChatModel,
    visionModel: environmentVisionModel,
    temperature: DEFAULTS.temperature,
    maxTokens: DEFAULTS.maxTokens,
    chatEnabled: true,
    visionEnabled: Boolean(process.env.DRO_VISION_API_KEY || process.env.OPENAI_API_KEY || process.env.DRO_CHAT_API_KEY),
    source: environmentKey ? 'environment' : 'none',
  };
  if (!userId || !process.env.DATABASE_URL) return environmentConfig;
  try {
    await ensureSchema();
    const result = await db().query('SELECT * FROM dro_ai_provider_settings WHERE user_id=$1 LIMIT 1', [userId]);
    const row = result.rows[0];
    if (!row) return environmentConfig;
    const encrypted = row.encrypted_api_key ? String(row.encrypted_api_key) : '';
    // Never let per-user endpoint settings redirect a server-wide environment key.
    // Custom provider URLs are honored only when this user supplied an encrypted key.
    const storedBaseUrl = String(row.base_url || environmentConfig.baseUrl);
    if (!encrypted) {
      if (!environmentKey || storedBaseUrl !== environmentConfig.baseUrl) return environmentConfig;
      return {
        ...environmentConfig,
        chatModel: String(row.chat_model || environmentConfig.chatModel),
        visionModel: String(row.vision_model || environmentConfig.visionModel),
        temperature: Number(row.temperature ?? DEFAULTS.temperature),
        maxTokens: Number(row.max_tokens ?? DEFAULTS.maxTokens),
        chatEnabled: Boolean(row.chat_enabled),
        visionEnabled: Boolean(row.vision_enabled),
      };
    }
    return {
      apiKey: decryptSecret(encrypted),
      baseUrl: storedBaseUrl,
      chatModel: String(row.chat_model || environmentConfig.chatModel),
      visionModel: String(row.vision_model || environmentConfig.visionModel),
      temperature: Number(row.temperature ?? DEFAULTS.temperature),
      maxTokens: Number(row.max_tokens ?? DEFAULTS.maxTokens),
      chatEnabled: Boolean(row.chat_enabled),
      visionEnabled: Boolean(row.vision_enabled),
      source: 'user',
    };
  } catch {
    return environmentConfig;
  }
}

export function publicDroAiConfig(config: DroAiProviderConfig) {
  return {
    configured: Boolean(config.apiKey),
    source: config.source,
    baseUrl: config.baseUrl,
    chatModel: config.chatModel,
    visionModel: config.visionModel,
    temperature: config.temperature,
    maxTokens: config.maxTokens,
    chatEnabled: config.chatEnabled,
    visionEnabled: config.visionEnabled,
    maskedKey: config.apiKey ? '••••••••' + config.apiKey.slice(-4) : '',
  };
}

export async function saveDroAiProviderConfig(userId: string, input: any) {
  if (!userId) throw new Error('A valid DRO session is required.');
  if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is unavailable; provider settings cannot be stored safely.');
  await ensureSchema();
  const current = await getDroAiProviderConfig(userId);
  const suppliedKey = typeof input.apiKey === 'string' ? input.apiKey.trim() : '';
  if (suppliedKey && (suppliedKey.length < 12 || suppliedKey.length > 500)) throw new Error('API key length is invalid.');
  const apiKey = input.clearApiKey === true ? '' : suppliedKey || (current.source === 'user' ? current.apiKey : '');
  const baseUrl = safeBaseUrl(input.baseUrl ?? current.baseUrl);
  if (!suppliedKey && input.clearApiKey !== true && current.source === 'environment' && baseUrl !== current.baseUrl) {
    throw new Error('To use a custom provider URL, enter your own API key first. Server-wide keys cannot be redirected.');
  }
  const chatModel = safeModel(input.chatModel ?? current.chatModel, DEFAULTS.chatModel);
  const visionModel = safeModel(input.visionModel ?? current.visionModel, chatModel);
  const temperature = Number(input.temperature ?? current.temperature);
  const maxTokens = Math.trunc(Number(input.maxTokens ?? current.maxTokens));
  if (!Number.isFinite(temperature) || temperature < 0 || temperature > 1.5) throw new Error('Temperature must be between 0 and 1.5.');
  if (!Number.isFinite(maxTokens) || maxTokens < 128 || maxTokens > 8192) throw new Error('Max response tokens must be between 128 and 8192.');
  const chatEnabled = input.chatEnabled === undefined ? current.chatEnabled : input.chatEnabled === true;
  const visionEnabled = input.visionEnabled === undefined ? current.visionEnabled : input.visionEnabled === true;
  const encrypted = apiKey ? encryptSecret(apiKey) : null;
  await db().query(`
    INSERT INTO dro_ai_provider_settings(user_id,encrypted_api_key,base_url,chat_model,vision_model,temperature,max_tokens,chat_enabled,vision_enabled,updated_at)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,NOW())
    ON CONFLICT(user_id) DO UPDATE SET
      encrypted_api_key=EXCLUDED.encrypted_api_key,base_url=EXCLUDED.base_url,
      chat_model=EXCLUDED.chat_model,vision_model=EXCLUDED.vision_model,
      temperature=EXCLUDED.temperature,max_tokens=EXCLUDED.max_tokens,
      chat_enabled=EXCLUDED.chat_enabled,vision_enabled=EXCLUDED.vision_enabled,updated_at=NOW()
  `, [userId, encrypted, baseUrl, chatModel, visionModel, temperature, maxTokens, chatEnabled, visionEnabled]);
  return publicDroAiConfig(await getDroAiProviderConfig(userId));
}
