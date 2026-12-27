import path from 'node:path';
import fs from 'node:fs';
import crypto from 'node:crypto';

// Load .env manually if present (zero extra dependency)
const envPath = path.resolve(process.cwd(), '.env');
if (fs.existsSync(envPath)) {
  const lines = fs.readFileSync(envPath, 'utf8').split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq <= 0) continue;
    const key = trimmed.slice(0, eq).trim();
    let val = trimmed.slice(eq + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    if (process.env[key] === undefined) {
      process.env[key] = val;
    }
  }
}

export interface LlmConfig {
  provider: 'gemini' | 'groq' | 'openrouter' | 'openai' | 'none';
  apiKey: string;
  baseUrl: string;
  model: string;
}

function detectLlm(): LlmConfig {
  if (process.env.GEMINI_API_KEY) {
    return {
      provider: 'gemini',
      apiKey: process.env.GEMINI_API_KEY,
      baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
      model: process.env.GEMINI_MODEL || 'gemini-3.5-flash-lite',
    };
  }
  if (process.env.GROQ_API_KEY) {
    return {
      provider: 'groq',
      apiKey: process.env.GROQ_API_KEY,
      baseUrl: 'https://api.groq.com/openai/v1',
      model: process.env.GROQ_MODEL || 'llama-3.1-8b-instant',
    };
  }
  if (process.env.OPENROUTER_API_KEY) {
    return {
      provider: 'openrouter',
      apiKey: process.env.OPENROUTER_API_KEY,
      baseUrl: 'https://openrouter.ai/api/v1',
      model: process.env.OPENROUTER_MODEL || 'meta-llama/llama-3.1-8b-instruct:free',
    };
  }
  if (process.env.LLM_API_KEY) {
    return {
      provider: 'openai',
      apiKey: process.env.LLM_API_KEY,
      baseUrl: (process.env.LLM_BASE_URL || 'https://api.openai.com/v1').replace(/\/+$/, ''),
      model: process.env.LLM_MODEL || 'gpt-4o-mini',
    };
  }
  return { provider: 'none', apiKey: '', baseUrl: '', model: '' };
}

const nodeEnv = process.env.NODE_ENV || 'development';
const fallbackSecret =
  nodeEnv === 'production'
    ? crypto.randomBytes(32).toString('hex')
    : crypto.createHash('sha256').update('krikbuzz-local-dev-secret').digest('hex');

if (nodeEnv === 'production' && !process.env.JWT_SECRET) {
  console.warn('[security] JWT_SECRET is not set in production; generated an ephemeral random secret.');
}

export const config = {
  port: Number(process.env.PORT || 4000),
  nodeEnv,
  instanceId: process.env.INSTANCE_ID || `inst-${crypto.randomBytes(3).toString('hex')}`,
  jwtSecret: process.env.JWT_SECRET || fallbackSecret,
  jwtTtlSeconds: 60 * 60 * 24 * 7, // 7 days
  sqlitePath: process.env.SQLITE_PATH || path.resolve(process.cwd(), 'data', 'krikbuzz.sqlite'),
  redisUrl: process.env.REDIS_URL || '',
  simulatorEnabled: (process.env.SIMULATOR_ENABLED ?? 'true').toLowerCase() !== 'false',
  simulatorIntervalMs: Math.max(500, Math.min(3000, Number(process.env.SIMULATOR_INTERVAL_MS || 2500))),
  corsOrigin: process.env.CORS_ORIGIN || '*',
  demoAdminEmail: process.env.DEMO_ADMIN_EMAIL || 'admin@krikbuzz.live',
  demoAdminPassword: process.env.DEMO_ADMIN_PASSWORD || 'AdminPass123!',
  demoFanEmail: process.env.DEMO_FAN_EMAIL || 'fan@krikbuzz.live',
  demoFanPassword: process.env.DEMO_FAN_PASSWORD || 'FanPass123!',
  llm: detectLlm(),
  llmTimeoutMs: Number(process.env.LLM_TIMEOUT_MS || 4500),
};
