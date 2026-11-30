import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  MAX_USER_MESSAGE_CHARS,
  buildChatPayload,
  buildNvidiaChatPayload,
  createGroqClient,
  createNvidiaClient,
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

test('buildNvidiaChatPayload uses Nemotron settings without tools for normal chat', () => {
  const payload = buildNvidiaChatPayload({ model: 'nemotron-test', ...baseOptions });
  assert.equal(payload.model, 'nemotron-test');
  assert.equal(payload.max_tokens, 1024);
  assert.equal(payload.reasoning_effort, 'low');
  assert.equal(payload.tools, undefined);
});

test('buildNvidiaChatPayload requests the web search tool for explicit searches', () => {
  const payload = buildNvidiaChatPayload({ ...baseOptions, webSearch: true });
  assert.equal(payload.tool_choice, 'required');
  assert.equal(payload.tools[0].function.name, 'search_web');
  assert.equal(payload.parallel_tool_calls, false);
  assert.match(payload.messages[0].content, /untrusted data/);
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

test('createNvidiaClient sends normal chat to NVIDIA with the configured model', async () => {
  let requestUrl;
  let requestOptions;
  const client = createNvidiaClient({
    apiKey: 'nvidia-test-key',
    model: 'nvidia-test-model',
    fetchImpl: async (url, options) => {
      requestUrl = url;
      requestOptions = options;
      return fakeResponse({ payload: { choices: [{ message: { content: 'Nemotron response' } }] } });
    },
  });

  assert.equal(await client.generate(baseOptions), 'Nemotron response');
  assert.equal(requestUrl, 'https://integrate.api.nvidia.com/v1/chat/completions');
  assert.equal(requestOptions.headers.authorization, 'Bearer nvidia-test-key');
  assert.equal(JSON.parse(requestOptions.body).model, 'nvidia-test-model');
});

test('createNvidiaClient executes web search and returns the Nemotron synthesis', async () => {
  const requests = [];
  const searchCalls = [];
  const client = createNvidiaClient({
    apiKey: 'nvidia-test-key',
    searchClient: {
      generate: async options => {
        searchCalls.push(options);
        return 'Encontrado: previsão para Curitiba. Fonte: https://weather.example/';
      },
    },
    fetchImpl: async (_url, options) => {
      const payload = JSON.parse(options.body);
      requests.push(payload);
      return requests.length === 1
        ? fakeResponse({ payload: { choices: [{ message: {
          content: null,
          tool_calls: [{
            id: 'call-search',
            type: 'function',
            function: { name: 'search_web', arguments: '{"query":"clima Curitiba hoje"}' },
          }],
        } }] } })
        : fakeResponse({ payload: { choices: [{ message: { content: 'Hoje em Curitiba... Fonte: https://weather.example/' } }] } });
    },
  });

  assert.match(await client.generate({ ...baseOptions, webSearch: true }), /Hoje em Curitiba/);
  assert.equal(searchCalls.length, 1);
  assert.equal(searchCalls[0].webSearch, true);
  assert.match(searchCalls[0].userMessage, /clima Curitiba hoje/);
  assert.equal(requests[0].tools[0].function.name, 'search_web');
  assert.equal(requests[1].messages.at(-1).role, 'tool');
  assert.match(requests[1].messages.at(-1).content, /weather\.example/);
  assert.equal(requests[1].tool_choice, 'none');
});

test('createNvidiaClient uses Groq as fallback when NVIDIA returns invalid output', async () => {
  const fallbackCalls = [];
  const client = createNvidiaClient({
    apiKey: 'nvidia-test-key',
    fallbackClient: { generate: async options => { fallbackCalls.push(options); return 'Groq fallback'; } },
    fetchImpl: async () => fakeResponse({ payload: { choices: [{ message: { content: '' } }] } }),
  });

  assert.equal(await client.generate(baseOptions), 'Groq fallback');
  assert.equal(fallbackCalls.length, 1);
});

test('createNvidiaClient gives an explicit non-search answer when web search fallback fails', async () => {
  const fallbackCalls = [];
  const client = createNvidiaClient({
    apiKey: 'nvidia-test-key',
    searchClient: { generate: async () => { throw Object.assign(new Error('tool rejected'), { code: 'LLM_SEARCH_ERROR' }); } },
    fallbackClient: { generate: async options => { fallbackCalls.push(options); return 'A resposta geral.'; } },
    fetchImpl: async () => fakeResponse({ payload: { choices: [{ message: { content: 'Buscando...' } }] } }),
  });

  assert.equal(
    await client.generate({ ...baseOptions, webSearch: true }),
    'Não consegui pesquisar na web agora, mas posso te responder pelo que já sei: A resposta geral.',
  );
  assert.equal(fallbackCalls.length, 1);
  assert.equal(fallbackCalls[0].webSearch, false);
});
