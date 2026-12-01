import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

function loadDotEnv() {
  try {
    const contents = readFileSync(resolve('.env'), 'utf8');
    for (const line of contents.split(/\r?\n/)) {
      const match = line.match(/^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
      if (!match || process.env[match[1]] !== undefined) continue;
      let value = match[2];
      if (value.startsWith('"') && value.endsWith('"')) {
        value = value.slice(1, -1).replace(/\\n/g, '\n').replace(/\\"/g, '"');
      } else if (value.startsWith("'") && value.endsWith("'")) {
        value = value.slice(1, -1);
      } else {
        value = value.replace(/\s+#.*$/, '').trim();
      }
      process.env[match[1]] = value;
    }
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
}

function integerEnv(name, fallback, { min = 0, max = Number.MAX_SAFE_INTEGER } = {}) {
  const raw = process.env[name];
  if (!raw) return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new Error(`${name} must be an integer between ${min} and ${max}`);
  }
  return value;
}

loadDotEnv();

function listEnv(name, fallback = []) {
  const raw = process.env[name];
  if (!raw) return fallback;
  return raw.split(',').map(item => item.trim()).filter(Boolean);
}

export const config = Object.freeze({
  phoneNumber: (process.env.PHONE_NUMBER || '').replace(/\D/g, ''),
  whatsappPairingMode: process.env.WHATSAPP_PAIRING_MODE?.trim().toLowerCase() || 'code',
  pairingQrToken: process.env.PAIRING_QR_TOKEN?.trim() || '',
  redisUrl: process.env.REDIS_URL?.trim() || '',
  redisToken: process.env.REDIS_TOKEN?.trim() || process.env.UPSTASH_REDIS_REST_TOKEN?.trim() || '',
  redisPrefix: process.env.REDIS_PREFIX?.trim() || 'bot-zap:auth:',
  packName: process.env.PACK_NAME?.trim() || 'COMUNIDADE DEV',
  authorName: process.env.AUTHOR_NAME?.trim() || 'Bot',
  milaCreatorPhoneNumber: (process.env.MILA_CREATOR_PHONE_NUMBER || '5596991480298').replace(/\D/g, ''),
  port: integerEnv('PORT', 7860, { min: 1, max: 65535 }),
  healthBindAddress: process.env.HEALTH_BIND_ADDRESS?.trim() || '0.0.0.0',
  healthToken: process.env.HEALTH_TOKEN?.trim() || '',
  taskDelayMs: integerEnv('TASK_DELAY_MS', 1200, { min: 0, max: 60000 }),
  maxBatchSize: integerEnv('MAX_BATCH_SIZE', 15, { min: 1, max: 15 }),
  maxImageBytes: integerEnv('MAX_IMAGE_MB', 10, { min: 1, max: 25 }) * 1024 * 1024,
  maxVideoBytes: integerEnv('MAX_VIDEO_MB', 15, { min: 1, max: 25 }) * 1024 * 1024,
  nvidiaApiKey: process.env.NVIDIA_API_KEY?.trim() || '',
  nvidiaModel: process.env.NVIDIA_MODEL?.trim() || 'nvidia/nemotron-3.5-super-vl-120b-a12b',
  groqApiKey: process.env.GROQ_API_KEY?.trim() || '',
  groqModel: process.env.GROQ_MODEL?.trim() || 'openai/gpt-oss-20b',
  groqFallbackModel: process.env.GROQ_FALLBACK_MODEL?.trim() || 'openai/gpt-oss-120b',
  personaHistoryMaxMessages: integerEnv('PERSONA_HISTORY_MAX_MESSAGES', 60, { min: 2, max: 100 }),
  personaHistoryTtlSeconds: integerEnv('PERSONA_HISTORY_TTL_SECONDS', 86400, { min: 60, max: 604800 }),
  personaRateLimitMs: integerEnv('PERSONA_RATE_LIMIT_MS', 8000, { min: 1000, max: 60000 }),
});
