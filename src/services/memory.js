import Redis from 'ioredis';
import { sanitizeCreatorControls } from './creatorControls.js';

const DEFAULT_REDIS_PREFIX = 'bot-zap:persona:';
const DEFAULT_TTL_SECONDS = 86400;
const DEFAULT_MAX_MESSAGES = 60;
const DEFAULT_MAX_LOCAL_CHATS = 50;
const DEFAULT_MAX_LOCAL_MOODS = 500;
const DEFAULT_MOOD_TTL_SECONDS = 30 * 24 * 60 * 60;
const MAX_CONTENT_CHARS = 4000;
const REST_TIMEOUT_MS = 5000;

function cloneMessages(messages) {
  return messages.map(message => ({ ...message }));
}

function sanitizeMessages(value, maxMessages) {
  if (!Array.isArray(value)) return [];
  const messages = [];
  for (const message of value) {
    if (!message || !['user', 'assistant'].includes(message.role)) continue;
    if (typeof message.content !== 'string' || !message.content.trim()) continue;
    messages.push({
      role: message.role,
      content: message.content.trim().slice(0, MAX_CONTENT_CHARS),
    });
  }
  return messages.slice(-Math.max(0, maxMessages));
}

function parseMessages(raw, maxMessages) {
  if (raw === null || raw === undefined || raw === '') return [];
  const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
  return sanitizeMessages(parsed, maxMessages);
}

const STOP_WORDS = new Set('a o as os um uma uns umas de do da dos das em no na nos nas para por com sem que qual como quando onde quem eu voce você ela ele isso isto aquilo me te se e ou mas meu minha seu sua sobre'.split(' '));

function retrievalTerms(text) {
  return new Set(String(text || '').toLocaleLowerCase('pt-BR')
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .match(/[a-z0-9]{3,}/g)?.filter(term => !STOP_WORDS.has(term)) || []);
}

function selectHistory(messages, { query = '', maxMessages = 16, recentMessages = 12, relevantExchanges = 2 } = {}) {
  const limit = Math.max(0, maxMessages);
  if (limit === 0) return [];
  if (messages.length <= recentMessages) return cloneMessages(messages.slice(-limit));

  let recentStart = Math.max(0, messages.length - recentMessages);
  if (messages[recentStart]?.role === 'assistant') recentStart += 1;
  const recent = messages.slice(recentStart);
  const terms = retrievalTerms(query);
  const candidates = [];
  for (let index = 0; index < recentStart; index += 1) {
    if (messages[index].role !== 'user') continue;
    let end = index + 1;
    if (messages[end]?.role === 'assistant') end += 1;
    const exchange = messages.slice(index, end);
    const text = exchange.map(item => item.content).join(' ');
    let score = 0;
    for (const term of retrievalTerms(text)) if (terms.has(term)) score += 1;
    if (score) candidates.push({ index, score, exchange });
    index = end - 1;
  }
  const selected = candidates.sort((a, b) => b.score - a.score || b.index - a.index)
    .slice(0, Math.max(0, relevantExchanges))
    .sort((a, b) => a.index - b.index)
    .flatMap(item => item.exchange);
  const history = [...selected, ...recent];
  return cloneMessages(history.slice(-limit));
}

function createRestTransport(redisUrl, redisToken, fetchImpl) {
  if (!redisToken) throw new Error('REDIS_TOKEN_REQUIRED');
  if (typeof fetchImpl !== 'function') throw new Error('FETCH_REQUIRED');
  const baseUrl = redisUrl.replace(/\/$/, '');

  return {
    async command(args) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), REST_TIMEOUT_MS);
      timer.unref();
      let response;
      try {
        response = await fetchImpl(baseUrl, {
          method: 'POST',
          headers: {
            authorization: `Bearer ${redisToken}`,
            'content-type': 'application/json',
          },
          body: JSON.stringify(args),
          signal: controller.signal,
        });
        const payload = await response.json();
        if (!response.ok || payload?.error) throw new Error('REDIS_REST_ERROR');
        return payload?.result;
      } finally {
        clearTimeout(timer);
      }
    },
    close: async () => {},
  };
}

function createTcpTransport(redisClient) {
  let connectionWarningShown = false;
  if (typeof redisClient.on === 'function') {
    redisClient.on('error', () => {
      if (connectionWarningShown) return;
      connectionWarningShown = true;
      console.warn('[memory] Redis TCP connection error; local fallback remains available');
    });
  }

  return {
    async command(args) {
      if (redisClient.status === 'wait' && typeof redisClient.connect === 'function') {
        await redisClient.connect();
      }
      return redisClient.call(...args);
    },
    async close() {
      if (redisClient.status === 'wait' || redisClient.status === 'end') return;
      try {
        if (typeof redisClient.quit === 'function') await redisClient.quit();
        else redisClient.disconnect?.();
      } catch {
        redisClient.disconnect?.();
      }
    },
  };
}

export function criarMemoriaPersona({
  redisUrl = '',
  redisToken = '',
  redisPrefix = DEFAULT_REDIS_PREFIX,
  ttlSeconds = DEFAULT_TTL_SECONDS,
  maxMessages = DEFAULT_MAX_MESSAGES,
  maxLocalChats = DEFAULT_MAX_LOCAL_CHATS,
  maxLocalMoods = DEFAULT_MAX_LOCAL_MOODS,
  moodTtlSeconds = DEFAULT_MOOD_TTL_SECONDS,
  fetchImpl = globalThis.fetch,
  agora = () => Date.now(),
  redisClient = null,
} = {}) {
  const localChats = new Map();
  const localMoods = new Map();
  const pendingWrites = new Map();
  const ttlMs = ttlSeconds * 1000;
  let revisionCounter = 0;
  let remote = null;
  let closePromise = null;
  let localCreatorControls = null;

  if (redisUrl) {
    try {
      remote = /^https?:\/\//i.test(redisUrl)
        ? createRestTransport(redisUrl, redisToken, fetchImpl)
        : createTcpTransport(redisClient || new Redis(redisUrl, {
          lazyConnect: true,
          maxRetriesPerRequest: 1,
          enableOfflineQueue: false,
          connectTimeout: 5000,
          keepAlive: 30000,
          retryStrategy: attempts => attempts <= 3 ? attempts * 500 : null,
        }));
    } catch {
      console.warn('[memory] Redis initialization failed; using local memory only');
    }
  }

  function readLocal(chatId) {
    const entry = localChats.get(chatId);
    if (!entry) return null;
    if (entry.expiresAt <= agora()) {
      localChats.delete(chatId);
      return null;
    }
    localChats.delete(chatId);
    localChats.set(chatId, entry);
    return entry;
  }

  function writeLocal(chatId, messages, { dirty, deleted = false }) {
    const entry = {
      messages: sanitizeMessages(messages, maxMessages),
      dirty,
      deleted,
      revision: ++revisionCounter,
      expiresAt: agora() + ttlMs,
    };
    localChats.delete(chatId);
    localChats.set(chatId, entry);
    while (localChats.size > Math.max(0, maxLocalChats)) {
      const oldest = localChats.keys().next().value;
      if (oldest === undefined) break;
      localChats.delete(oldest);
    }
    return entry;
  }

  async function enqueueRemote(chatId, operation) {
    const previous = pendingWrites.get(chatId) || Promise.resolve();
    const current = previous.catch(() => {}).then(operation);
    pendingWrites.set(chatId, current);
    try {
      await current;
    } finally {
      if (pendingWrites.get(chatId) === current) pendingWrites.delete(chatId);
    }
  }

  async function obterHistorico(chatId, options = {}) {
    if (!remote) return selectHistory(readLocal(chatId)?.messages || [], options);
    const backend = remote;

    try {
      const raw = await backend.command(['GET', `${redisPrefix}history:${chatId}`]);
      const current = readLocal(chatId);
      if (current?.dirty) return selectHistory(current.messages, options);

      const messages = parseMessages(raw, maxMessages);
      if (messages.length) writeLocal(chatId, messages, { dirty: false });
      else localChats.delete(chatId);
      return selectHistory(messages, options);
    } catch {
      console.warn('[memory] Redis read failed; using local fallback');
      return selectHistory(readLocal(chatId)?.messages || [], options);
    }
  }

  async function adicionarMensagem(chatId, role, content) {
    if (!['user', 'assistant'].includes(role)) throw new TypeError('Invalid history role');
    if (typeof content !== 'string' || !content.trim()) throw new TypeError('History content must be text');

    const previous = readLocal(chatId);
    const entry = writeLocal(chatId, [...(previous?.messages || []), { role, content }], {
      dirty: Boolean(remote),
    });
    if (!remote) return;
    const backend = remote;

    await enqueueRemote(chatId, async () => {
      const snapshot = readLocal(chatId);
      if (!snapshot || snapshot.deleted) return;
      const revision = snapshot.revision;
      const serialized = JSON.stringify(snapshot.messages);
      try {
        await backend.command([
          'SET', `${redisPrefix}history:${chatId}`, serialized, 'EX', String(ttlSeconds),
        ]);
        const current = readLocal(chatId);
        if (current?.revision === revision) current.dirty = false;
      } catch {
        console.warn(`[memory] Redis write failed; ${entry.messages.length} message(s) retained locally`);
      }
    });
  }

  async function limparHistorico(chatId) {
    if (!remote) {
      localChats.delete(chatId);
      return;
    }
    const backend = remote;
    const tombstone = writeLocal(chatId, [], { dirty: true, deleted: true });

    await enqueueRemote(chatId, async () => {
      try {
        await backend.command(['DEL', `${redisPrefix}history:${chatId}`]);
        const current = readLocal(chatId);
        if (current?.revision === tombstone.revision) localChats.delete(chatId);
      } catch {
        console.warn('[memory] Redis delete failed; local history remains cleared');
      }
    });
  }

  function moodKey(chatId, senderId) {
    return `${redisPrefix}mood:${encodeURIComponent(senderId)}`;
  }

  function readLocalMood(key) {
    const entry = localMoods.get(key);
    if (!entry) return null;
    if (entry.expiresAt <= agora()) {
      localMoods.delete(key);
      return null;
    }
    localMoods.delete(key);
    localMoods.set(key, entry);
    return entry.value;
  }

  async function obterHumor(chatId, senderId) {
    if (typeof chatId !== 'string' || !chatId || typeof senderId !== 'string' || !senderId) return null;
    const key = moodKey(chatId, senderId);
    const cached = readLocalMood(key);
    if (cached) return { ...cached };
    if (!remote) return null;
    try {
      const raw = await remote.command(['GET', key]);
      if (typeof raw !== 'string') return null;
      const value = JSON.parse(raw);
      if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
      const entry = { value, expiresAt: agora() + moodTtlSeconds * 1000 };
      localMoods.set(key, entry);
      while (localMoods.size > Math.max(0, maxLocalMoods)) {
        localMoods.delete(localMoods.keys().next().value);
      }
      return { ...value };
    } catch {
      console.warn('[memory] Redis mood read failed; using local fallback');
      return null;
    }
  }

  async function salvarHumor(chatId, senderId, value) {
    if (typeof chatId !== 'string' || !chatId || typeof senderId !== 'string' || !senderId) return;
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new TypeError('Invalid mood state');
    const key = moodKey(chatId, senderId);
    localMoods.delete(key);
    localMoods.set(key, { value: { ...value }, expiresAt: agora() + moodTtlSeconds * 1000 });
    while (localMoods.size > Math.max(0, maxLocalMoods)) {
      localMoods.delete(localMoods.keys().next().value);
    }
    if (!remote) return;
    try {
      await remote.command(['SET', key, JSON.stringify(value), 'EX', String(moodTtlSeconds)]);
    } catch {
      console.warn('[memory] Redis mood write failed; local state remains available');
    }
  }

  const creatorControlsKey = `${redisPrefix}creator-controls`;

  async function obterControlesCriador() {
    if (localCreatorControls) return sanitizeCreatorControls(localCreatorControls);
    if (!remote) {
      localCreatorControls = sanitizeCreatorControls(null);
      return sanitizeCreatorControls(localCreatorControls);
    }
    try {
      const raw = await remote.command(['GET', creatorControlsKey]);
      localCreatorControls = sanitizeCreatorControls(raw ? JSON.parse(raw) : null);
      return sanitizeCreatorControls(localCreatorControls);
    } catch {
      console.warn('[memory] Redis creator-control read failed; using local defaults');
      return sanitizeCreatorControls(null);
    }
  }

  async function salvarControlesCriador(value) {
    const controls = sanitizeCreatorControls(value);
    if (controls.mutedSenders.length > 100) throw new RangeError('Too many muted senders');
    localCreatorControls = controls;
    if (!remote) return true;
    try {
      await remote.command(['SET', creatorControlsKey, JSON.stringify(controls)]);
      return true;
    } catch {
      console.warn('[memory] Redis creator-control write failed; state remains local');
      return false;
    }
  }

  async function fechar() {
    if (closePromise) return closePromise;
    const backend = remote;
    remote = null;
    closePromise = (async () => {
      for (const pending of pendingWrites.values()) await pending.catch(() => {});
      if (backend) await backend.close();
    })();
    return closePromise;
  }

  return {
    obterHistorico,
    adicionarMensagem,
    limparHistorico,
    obterHumor,
    salvarHumor,
    obterControlesCriador,
    salvarControlesCriador,
    fechar,
  };
}
