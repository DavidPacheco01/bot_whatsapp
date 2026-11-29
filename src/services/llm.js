const GROQ_CHAT_COMPLETIONS_URL = 'https://api.groq.com/openai/v1/chat/completions';
const REQUEST_TIMEOUT_MS = 18000;
const PRIMARY_RATE_LIMIT_WINDOW_MS = 60000;
const FALLBACK_RESPONSE_COUNT = 5;
const MAX_OUTPUT_TOKENS = 300;

export const DEFAULT_INPUT_TOKEN_BUDGET = 3500;
export const MAX_USER_MESSAGE_CHARS = 4000;

export function estimateTokens(text) {
  return Math.ceil(String(text || '').length / 4);
}

export function normalizeUserText(text) {
  if (typeof text !== 'string') return '';
  return text.trim().slice(0, MAX_USER_MESSAGE_CHARS);
}

function parseMarkdownTableRow(line) {
  return line.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map(cell => cell.trim());
}

export function formatWhatsAppResponse(response) {
  const lines = String(response || '').replace(/\r\n?/g, '\n').split('\n');
  const formatted = [];
  for (let index = 0; index < lines.length;) {
    if (lines[index].includes('|') && /^\s*\|?\s*:?-{3,}:?\s*(?:\|\s*:?-{3,}:?\s*)+\|?\s*$/.test(lines[index + 1] || '')) {
      const headers = parseMarkdownTableRow(lines[index]);
      index += 2;
      while (index < lines.length && lines[index].includes('|') && !/^\s*\|?\s*:?-{3,}:?\s*(?:\|\s*:?-{3,}:?\s*)+\|?\s*$/.test(lines[index])) {
        const cells = parseMarkdownTableRow(lines[index]);
        const fields = cells.map((cell, cellIndex) => cell && headers[cellIndex]
          ? `${headers[cellIndex]}: ${cell}`
          : cell).filter(Boolean);
        if (fields.length) formatted.push(`• ${fields.join(' — ')}`);
        index += 1;
      }
      continue;
    }
    formatted.push(lines[index]);
    index += 1;
  }

  return formatted.join('\n')
    .replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, '$1: $2')
    .replace(/[〖【]\d+†L\d+(?:-L\d+)?[〗】]/g, '')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/\*\*(.+?)\*\*/g, '*$1*')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/\n[ \t]+/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export function normalizeHistory(history, { maxMessages = 12, maxMessageChars = MAX_USER_MESSAGE_CHARS } = {}) {
  if (!Array.isArray(history)) return [];
  const normalized = [];
  for (const message of history) {
    if (!message || !['user', 'assistant'].includes(message.role)) continue;
    if (typeof message.content !== 'string') continue;
    const content = message.content.trim().slice(0, maxMessageChars);
    if (content) normalized.push({ role: message.role, content });
  }
  return normalized.slice(-Math.max(0, maxMessages));
}

export function truncateHistory(history, {
  maxMessages = 12,
  systemPrompt = '',
  userMessage = '',
  tokenBudget = DEFAULT_INPUT_TOKEN_BUDGET,
} = {}) {
  const result = normalizeHistory(history, { maxMessages });
  if (result[0]?.role === 'assistant') result.shift();

  const fixedTokens = estimateTokens(systemPrompt) + estimateTokens(userMessage);
  const availableTokens = Math.max(0, tokenBudget - fixedTokens);
  const historyTokens = () => result.reduce((total, message) => total + estimateTokens(message.content), 0);

  // Remove complete oldest exchanges so the payload never starts with an orphaned answer.
  while (result.length && historyTokens() > availableTokens) {
    result.shift();
    if (result[0]?.role === 'assistant') result.shift();
  }
  return result;
}

export function buildChatPayload({
  model,
  systemPrompt,
  history = [],
  userMessage,
  maxMessages = 12,
  tokenBudget = DEFAULT_INPUT_TOKEN_BUDGET,
  webSearch = false,
}) {
  const cleanUserMessage = normalizeUserText(userMessage);
  const messages = [
    { role: 'system', content: String(systemPrompt || '') },
    ...truncateHistory(history, {
      maxMessages,
      systemPrompt,
      userMessage: cleanUserMessage,
      tokenBudget,
    }),
    { role: 'user', content: cleanUserMessage },
  ];

  const payload = {
    model,
    messages,
    temperature: webSearch ? 1 : 0.7,
    max_tokens: MAX_OUTPUT_TOKENS,
    stream: false,
  };

  if (webSearch) {
    delete payload.max_tokens;
    payload.max_completion_tokens = 2048;
    payload.tools = [{ type: 'browser_search' }];
    payload.tool_choice = 'required';
    payload.citation_options = 'disabled';
  }
  return payload;
}

function requestError(code, status = 0) {
  const error = new Error(code);
  error.code = code;
  if (status) error.status = status;
  return error;
}

function safeProviderErrorMessage(message, options) {
  if (typeof message !== 'string') return '';
  let safe = message;
  const requestText = [options.systemPrompt, options.userMessage, ...(options.history || []).map(item => item?.content)];
  for (const value of requestText) {
    if (typeof value === 'string' && value.length >= 4) safe = safe.replaceAll(value, '[redacted text]');
  }
  return safe
    .replace(/https?:\/\/\S+/gi, '[redacted URL]')
    .replace(/Bearer\s+\S+/gi, 'Bearer [redacted]')
    .replace(/\b(?:gsk_|sk-)[a-zA-Z0-9_-]{12,}\b/gi, '[redacted key]')
    .replace(/[a-zA-Z0-9_-]{48,}/g, '[redacted value]')
    .replace(/\s+/g, ' ')
    .slice(0, 240);
}

function readPositiveInteger(value) {
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
}

export function createGroqClient({
  apiKey,
  primaryModel,
  fallbackModel,
  fetchImpl = globalThis.fetch,
  timeoutMs = REQUEST_TIMEOUT_MS,
}) {
  if (!apiKey) throw new Error('GROQ_API_KEY is required');
  if (typeof fetchImpl !== 'function') throw new Error('fetch is required');

  let consecutivePrimaryRateLimits = 0;
  let lastPrimaryRateLimitAt = 0;
  let fallbackResponsesRemaining = 0;
  const observedLimits = new Map();

  function observeRateLimits(model, headers) {
    const tokens = readPositiveInteger(headers.get('x-ratelimit-limit-tokens'));
    const requests = readPositiveInteger(headers.get('x-ratelimit-limit-requests'));
    const remainingTokens = readPositiveInteger(headers.get('x-ratelimit-remaining-tokens'));
    const previous = observedLimits.get(model);
    observedLimits.set(model, { tokens, requests, remainingTokens });
    if (!previous && (tokens !== null || requests !== null)) {
      console.log(`[llm] Rate limits observed model=${model} tokensPerMinute=${tokens ?? 'unknown'} requestsPerDay=${requests ?? 'unknown'}`);
    }
  }

  function inputTokenBudget(model, preferredBudget) {
    const observedTokens = observedLimits.get(model)?.tokens;
    if (observedTokens === null || observedTokens === undefined) return preferredBudget;
    // Keep headroom for the answer and other requests in the same TPM window.
    return Math.max(1000, Math.min(preferredBudget, Math.floor(observedTokens / 2)));
  }

  async function requestModel(model, options) {
    const startedAt = Date.now();
    const controller = new AbortController();
    const requestTimeoutMs = options.webSearch ? Math.max(timeoutMs, 45000) : timeoutMs;
    const timer = setTimeout(() => controller.abort(), requestTimeoutMs);
    timer.unref();
    let response;
    let payload;
    try {
      response = await fetchImpl(GROQ_CHAT_COMPLETIONS_URL, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${apiKey}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify(buildChatPayload({
          ...options,
          model,
          tokenBudget: inputTokenBudget(model, options.tokenBudget),
        })),
        signal: controller.signal,
      });
      observeRateLimits(model, response.headers);
      try {
        payload = await response.json();
      } catch (error) {
        if (error?.name === 'SyntaxError') payload = null;
        else throw error;
      }
    } catch (error) {
      throw requestError(error?.name === 'AbortError' ? 'LLM_TIMEOUT' : 'LLM_NETWORK_ERROR');
    } finally {
      clearTimeout(timer);
    }

    if (!response.ok) {
      const providerError = payload?.error || {};
      const diagnostic = ['code', 'param', 'type']
        .map(key => {
          const value = providerError[key];
          return typeof value === 'string' && /^[a-zA-Z0-9_.-]{1,80}$/.test(value)
            ? ` ${key}=${value}`
            : '';
        })
        .join('');
      const safeMessage = safeProviderErrorMessage(providerError.message, options);
      console.warn(`[llm] Groq HTTP error model=${model} status=${response.status}${diagnostic}${safeMessage ? ` message=${safeMessage}` : ''} durationMs=${Date.now() - startedAt}`);
      throw requestError(response.status === 429 ? 'LLM_RATE_LIMIT' : 'LLM_HTTP_ERROR', response.status);
    }
    const content = payload?.choices?.[0]?.message?.content;
    if (typeof content !== 'string' || !content.trim()) {
      throw requestError('LLM_INVALID_RESPONSE');
    }
    console.log(`[llm] Groq response model=${model} durationMs=${Date.now() - startedAt}`);
    return options.webSearch ? formatWhatsAppResponse(content.trim()) : content.trim();
  }

  async function generate(options) {
    if (fallbackResponsesRemaining > 0) {
      fallbackResponsesRemaining -= 1;
      return requestModel(fallbackModel, options);
    }

    try {
      const result = await requestModel(primaryModel, options);
      consecutivePrimaryRateLimits = 0;
      return result;
    } catch (error) {
      if (error.status !== 429) {
        consecutivePrimaryRateLimits = 0;
        if (error.code === 'LLM_INVALID_RESPONSE' && fallbackModel !== primaryModel) {
          console.warn(`[llm] ${primaryModel} returned no text; trying fallback model=${fallbackModel}`);
          return requestModel(fallbackModel, options);
        }
        throw error;
      }

      const now = Date.now();
      consecutivePrimaryRateLimits = now - lastPrimaryRateLimitAt <= PRIMARY_RATE_LIMIT_WINDOW_MS
        ? consecutivePrimaryRateLimits + 1
        : 1;
      lastPrimaryRateLimitAt = now;

      if (consecutivePrimaryRateLimits >= 2 && fallbackModel !== primaryModel) {
        fallbackResponsesRemaining = FALLBACK_RESPONSE_COUNT;
        consecutivePrimaryRateLimits = 0;
        console.warn(`[llm] Primary model rate limited twice; using fallback for ${FALLBACK_RESPONSE_COUNT} responses`);
      }
      if (fallbackModel === primaryModel) throw error;

      // A single primary 429 can still be answered by the independent fallback model quota.
      if (fallbackResponsesRemaining > 0) fallbackResponsesRemaining -= 1;
      return requestModel(fallbackModel, options);
    }
  }

  return { generate };
}
