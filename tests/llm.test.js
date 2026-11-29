import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  MAX_USER_MESSAGE_CHARS,
  buildChatPayload,
  createGroqClient,
  estimateTokens,
  formatWhatsAppResponse,
  normalizeHistory,
  normalizeUserText,
  truncateHistory,
} from '../src/services/llm.js';

const baseOptions = {
  systemPrompt: 'System prompt',
  history: [],
  userMessage: 'Hello',
};

function fakeResponse({ status = 200, payload, headers = {} }) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: new Headers(headers),
    json: async () => payload,
  };
}

function fakeClient(fetchImpl, options = {}) {
  return createGroqClient({
    apiKey: 'test-key',
    primaryModel: 'primary-model',
    fallbackModel: 'fallback-model',
    fetchImpl,
    ...options,
  });
}

test('estimateTokens handles empty values and rounds character quarters up', () => {
  assert.equal(estimateTokens(''), 0);
  assert.equal(estimateTokens(undefined), 0);
  assert.equal(estimateTokens(null), 0);
  assert.equal(estimateTokens('abcd'), 1);
  assert.equal(estimateTokens('abcde'), 2);
  assert.equal(estimateTokens('abcdefghi'), 3);
});

test('normalizeUserText trims, limits characters and rejects non-strings', () => {
  assert.equal(normalizeUserText('  hello world  '), 'hello world');
  assert.equal(normalizeUserText('x'.repeat(MAX_USER_MESSAGE_CHARS + 100)).length, MAX_USER_MESSAGE_CHARS);
  assert.equal(normalizeUserText(123), '');
  assert.equal(normalizeUserText(null), '');
  assert.equal(normalizeUserText(undefined), '');
});

test('normalizeHistory discards invalid entries and limits message characters', () => {
  const result = normalizeHistory([
    { role: 'system', content: 'not allowed' },
    { role: 'user', content: 123 },
    null,
    { role: 'user', content: '  valid  ' },
    { role: 'assistant', content: '  123456789  ' },
  ], { maxMessageChars: 5 });

  assert.deepEqual(result, [
    { role: 'user', content: 'valid' },
    { role: 'assistant', content: '12345' },
  ]);
});

test('normalizeHistory keeps the latest messages and handles empty inputs', () => {
  const history = Array.from({ length: 6 }, (_, index) => ({
    role: index % 2 === 0 ? 'user' : 'assistant',
    content: `message-${index}`,
  }));
  assert.deepEqual(
    normalizeHistory(history, { maxMessages: 3 }).map(message => message.content),
    ['message-3', 'message-4', 'message-5'],
  );
  assert.deepEqual(normalizeHistory([], { maxMessages: 3 }), []);
  assert.deepEqual(normalizeHistory(null), []);
  assert.deepEqual(normalizeHistory('not-an-array'), []);
});

test('truncateHistory removes an orphaned assistant message at the start', () => {
  const history = [
    { role: 'assistant', content: 'orphan' },
    { role: 'user', content: 'question' },
    { role: 'assistant', content: 'answer' },
  ];
  assert.deepEqual(truncateHistory(history, { tokenBudget: 1000 }), history.slice(1));
});

test('truncateHistory preserves the complete history when it fits the budget', () => {
  const history = [
    { role: 'user', content: 'first question' },
    { role: 'assistant', content: 'first answer' },
    { role: 'user', content: 'second question' },
    { role: 'assistant', content: 'second answer' },
  ];
  assert.deepEqual(truncateHistory(history, {
    systemPrompt: 'system',
    userMessage: 'current',
    tokenBudget: 1000,
  }), history);
});

test('truncateHistory removes the oldest complete exchanges first', () => {
  const history = [
    { role: 'user', content: 'first question' },
    { role: 'assistant', content: 'first answer' },
    { role: 'user', content: 'second question' },
    { role: 'assistant', content: 'second answer' },
    { role: 'user', content: 'third question' },
    { role: 'assistant', content: 'third answer' },
  ];
  const systemPrompt = 'system prompt';
  const userMessage = 'current question';
  const retained = history.slice(-2);
  const retainedTokens = retained.reduce((total, message) => total + estimateTokens(message.content), 0);
  const tokenBudget = estimateTokens(systemPrompt) + estimateTokens(userMessage) + retainedTokens;

  const result = truncateHistory(history, { systemPrompt, userMessage, tokenBudget });
  assert.deepEqual(result, retained);
  assert.equal(result[0].role, 'user');
});

test('truncateHistory can remove all history with a very small token budget', () => {
  const history = [
    { role: 'user', content: 'question' },
    { role: 'assistant', content: 'answer' },
  ];
  assert.deepEqual(truncateHistory(history, {
    systemPrompt: 'large system prompt',
    userMessage: 'current message',
    tokenBudget: 1,
  }), []);
});

test('buildChatPayload preserves system, ordered history and normalized current message', () => {
  const history = [
    { role: 'user', content: 'earlier question' },
    { role: 'assistant', content: 'earlier answer' },
  ];
  const payload = buildChatPayload({
    model: 'test-model',
    systemPrompt: 'persona instructions',
    history,
    userMessage: '  current question  ',
    tokenBudget: 1000,
  });

  assert.deepEqual(payload, {
    model: 'test-model',
    messages: [
      { role: 'system', content: 'persona instructions' },
      ...history,
      { role: 'user', content: 'current question' },
    ],
    temperature: 0.7,
    max_tokens: 300,
    stream: false,
  });
});

test('buildChatPayload enables browser search only when requested', () => {
  assert.equal(buildChatPayload({ model: 'test-model', ...baseOptions }).tools, undefined);
  assert.deepEqual(buildChatPayload({
    model: 'openai/gpt-oss-20b',
    ...baseOptions,
    webSearch: true,
  }), {
    model: 'openai/gpt-oss-20b',
    messages: [
      { role: 'system', content: 'System prompt' },
      { role: 'user', content: 'Hello' },
    ],
    temperature: 1,
    stream: false,
    max_completion_tokens: 2048,
    tools: [{ type: 'browser_search' }],
    tool_choice: 'required',
    citation_options: 'disabled',
  });
});

test('formatWhatsAppResponse turns tables and markdown links into readable WhatsApp text', () => {
  const response = [
    '### Clima local',
    '| Estação | Condição |',
    '|---------|----------|',
    '| Verão | Quente e chuvoso 【1†L10-L12】 |',
    'Fonte: [Climate map](https://example.com/climate)',
  ].join('\n');

  assert.equal(formatWhatsAppResponse(response), [
    'Clima local',
    '• Estação: Verão — Condição: Quente e chuvoso',
    'Fonte: Climate map: https://example.com/climate',
  ].join('\n'));
});

test('createGroqClient returns content from a successful response', async () => {
  let requestedModel;
  const client = fakeClient(async (_url, options) => {
    requestedModel = JSON.parse(options.body).model;
    return fakeResponse({ payload: { choices: [{ message: { content: 'Mila response' } }] } });
  });

  assert.equal(await client.generate(baseOptions), 'Mila response');
  assert.equal(requestedModel, 'primary-model');
});

test('createGroqClient tries the fallback after a single primary 429', async () => {
  const requestedModels = [];
  const client = fakeClient(async (_url, options) => {
    const model = JSON.parse(options.body).model;
    requestedModels.push(model);
    if (model === 'primary-model') return fakeResponse({ status: 429, payload: {} });
    return fakeResponse({ payload: { choices: [{ message: { content: 'Fallback response' } }] } });
  });

  assert.equal(await client.generate(baseOptions), 'Fallback response');
  assert.deepEqual(requestedModels, ['primary-model', 'fallback-model']);
});

test('createGroqClient circuit sends the next request directly to fallback after two 429s', async () => {
  let primaryCalls = 0;
  let fallbackCalls = 0;
  const client = fakeClient(async (_url, options) => {
    const model = JSON.parse(options.body).model;
    if (model === 'primary-model') {
      primaryCalls += 1;
      return fakeResponse({ status: 429, payload: {} });
    }
    fallbackCalls += 1;
    return fakeResponse({ payload: { choices: [{ message: { content: 'Fallback response' } }] } });
  });

  await client.generate(baseOptions);
  await client.generate(baseOptions);
  assert.equal(primaryCalls, 2);

  await client.generate(baseOptions);
  assert.equal(primaryCalls, 2);
  assert.equal(fallbackCalls, 3);
});

test('createGroqClient rejects with LLM_TIMEOUT when fetch only settles on abort', async () => {
  const client = fakeClient((_url, { signal }) => new Promise((_resolve, reject) => {
    const onAbort = () => {
      const error = new Error('Request aborted');
      error.name = 'AbortError';
      reject(error);
    };
    if (signal.aborted) onAbort();
    else signal.addEventListener('abort', onAbort, { once: true });
  }), { timeoutMs: 5 });

  // The client timeout is unref'd; keep this isolated test's event loop alive.
  const keepAlive = setTimeout(() => {}, 100);
  try {
    await assert.rejects(client.generate(baseOptions), error => {
      assert.equal(error.code, 'LLM_TIMEOUT');
      return true;
    });
  } finally {
    clearTimeout(keepAlive);
  }
});

test('createGroqClient rejects a 200 response without choices as invalid', async () => {
  const client = fakeClient(async () => fakeResponse({ payload: { unexpected: true } }));
  await assert.rejects(client.generate(baseOptions), error => {
    assert.equal(error.code, 'LLM_INVALID_RESPONSE');
    return true;
  });
});

test('createGroqClient tries the fallback when the primary returns no text', async () => {
  const requestedModels = [];
  const client = fakeClient(async (_url, options) => {
    const model = JSON.parse(options.body).model;
    requestedModels.push(model);
    return model === 'primary-model'
      ? fakeResponse({ payload: { choices: [{ message: { content: '' } }] } })
      : fakeResponse({ payload: { choices: [{ message: { content: 'Fallback response' } }] } });
  });

  assert.equal(await client.generate(baseOptions), 'Fallback response');
  assert.deepEqual(requestedModels, ['primary-model', 'fallback-model']);
});
