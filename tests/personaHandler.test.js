import { test } from 'node:test';
import assert from 'node:assert/strict';
import { criarPersonaHandler, devePesquisar } from '../src/handlers/personaHandler.js';

function createMemoryFake() {
  const historyCalls = [];
  const additions = [];
  return {
    historyCalls,
    additions,
    obterHistorico: async chatId => {
      historyCalls.push(chatId);
      return [{ role: 'user', content: 'previous question' }];
    },
    adicionarMensagem: async (chatId, role, content) => {
      additions.push({ chatId, role, content });
    },
  };
}

function createContext(replies) {
  return {
    texto: 'current question',
    remetente: 'chat-a',
    reply: async content => {
      replies.push(content);
    },
  };
}

test('devePesquisar detects explicit search requests and external URLs', () => {
  assert.equal(devePesquisar('Mila, pesquise a previsão para amanhã'), true);
  assert.equal(devePesquisar('busca informações sobre o jogo'), true);
  assert.equal(devePesquisar('Analisa este link https://example.com/artigo'), true);
  assert.equal(devePesquisar('qual é a capital da França?'), false);
});

test('replies when llm succeeds', async () => {
  const replies = [];
  const generateCalls = [];
  const memory = createMemoryFake();
  const handler = criarPersonaHandler({
    groqApiKey: 'test-key',
    llmClient: {
      generate: async options => {
        generateCalls.push(options);
        return 'Mila response';
      },
    },
    memory,
    agora: () => 1000,
    cooldownMap: new Map(),
  });

  await handler(createContext(replies));

  assert.deepEqual(replies, [{ text: 'Mila response' }]);
  assert.deepEqual(memory.historyCalls, ['chat-a']);
  assert.equal(generateCalls.length, 1);
  assert.ok(generateCalls[0].systemPrompt.includes('Mila'));
  assert.deepEqual(generateCalls[0].history, [
    { role: 'user', content: 'previous question' },
  ]);
  assert.equal(generateCalls[0].userMessage, 'current question');
  assert.equal(generateCalls[0].webSearch, false);
  assert.deepEqual(memory.additions, [
    { chatId: 'chat-a', role: 'user', content: 'current question' },
    { chatId: 'chat-a', role: 'assistant', content: 'Mila response' },
  ]);
});

test('requests browser search when the message asks for a search', async () => {
  const generateCalls = [];
  const handler = criarPersonaHandler({
    groqApiKey: 'test-key',
    llmClient: { generate: async options => { generateCalls.push(options); return 'Found sources'; } },
    memory: createMemoryFake(),
    agora: () => 1000,
    cooldownMap: new Map(),
  });

  await handler({
    ...createContext([]),
    texto: 'Mila, pesquise as notícias de hoje',
  });

  assert.equal(generateCalls[0].webSearch, true);
});

test('uses academic context when a short reply quotes the assignment reminder', async () => {
  let generated;
  const handler = criarPersonaHandler({
    groqApiKey: 'test-key',
    llmClient: { generate: async options => { generated = options; return 'É a Somativa 2.'; } },
    memory: createMemoryFake(),
    agora: () => 1000,
    cooldownMap: new Map(),
  });

  await handler({
    ...createContext([]),
    texto: 'que trabalho?',
    metadata: { quotedText: 'Hoje vence a Somativa 2 de Fundamentos de Programação Web às 23h59.' },
  });

  assert.match(generated.systemPrompt, /INFORMAÇÕES ACADÊMICAS CONFIRMADAS/);
  assert.match(generated.systemPrompt, /MySQL/);
  assert.match(generated.userMessage, /Mensagem citada como contexto: Hoje vence/);
});

test('can retain a proactive assistant message in the chat history', async () => {
  const memory = createMemoryFake();
  const handler = criarPersonaHandler({ memory });

  await handler.rememberAssistantMessage('group@g.us', 'Lembrete enviado ao grupo');

  assert.deepEqual(memory.additions, [{
    chatId: 'group@g.us',
    role: 'assistant',
    content: 'Lembrete enviado ao grupo',
  }]);
});

test('cooldown is per sender, so another group participant can call Mila immediately', async () => {
  let now = 1000;
  const generateCalls = [];
  const handler = criarPersonaHandler({
    groqApiKey: 'test-key',
    llmClient: {
      generate: async options => { generateCalls.push(options); return 'Mila response'; },
    },
    memory: createMemoryFake(),
    agora: () => now,
    cooldownMap: new Map(),
  });
  const groupContext = rateLimitKey => ({
    ...createContext([]),
    remetente: 'group@g.us',
    rateLimitKey,
    reply: async () => {},
  });

  await handler(groupContext('sender-a@s.whatsapp.net'));
  now += 1000;
  await handler(groupContext('sender-b@s.whatsapp.net'));
  now += 1000;
  await handler(groupContext('sender-a@s.whatsapp.net'));

  assert.equal(generateCalls.length, 2);
});

test('silent when GROQ_API_KEY is empty', async () => {
  const replies = [];
  const memory = createMemoryFake();
  let generateCalls = 0;
  const handler = criarPersonaHandler({
    groqApiKey: '',
    llmClient: {
      generate: async () => {
        generateCalls += 1;
        return 'unexpected';
      },
    },
    memory,
  });

  await assert.doesNotReject(handler(createContext(replies)));
  assert.equal(replies.length, 0);
  assert.equal(generateCalls, 0);
  assert.equal(memory.historyCalls.length, 0);
});

test('silent on LLM timeout', async () => {
  const replies = [];
  const memory = createMemoryFake();
  const handler = criarPersonaHandler({
    groqApiKey: 'test-key',
    llmClient: {
      generate: async () => {
        const error = new Error('Request aborted');
        error.name = 'AbortError';
        throw error;
      },
    },
    memory,
    agora: () => 1000,
  });

  await assert.doesNotReject(handler(createContext(replies)));
  assert.equal(replies.length, 0);
  assert.equal(memory.additions.length, 0);
});

test('silent on LLM 429', async () => {
  const replies = [];
  const memory = createMemoryFake();
  const handler = criarPersonaHandler({
    groqApiKey: 'test-key',
    llmClient: {
      generate: async () => {
        const error = new Error('Rate limited');
        error.status = 429;
        throw error;
      },
    },
    memory,
    agora: () => 1000,
  });

  await assert.doesNotReject(handler(createContext(replies)));
  assert.equal(replies.length, 0);
  assert.equal(memory.additions.length, 0);
});

test('silent when cooldown blocks', async () => {
  const replies = [];
  const memory = createMemoryFake();
  const cooldownMap = new Map();
  const cooldownCalls = [];
  let generateCalls = 0;
  const handler = criarPersonaHandler({
    groqApiKey: 'test-key',
    llmClient: {
      generate: async () => {
        generateCalls += 1;
        return 'unexpected';
      },
    },
    memory,
    cooldownMap,
    agora: () => 1234,
    personaRateLimitMs: 8000,
    podeResponderImpl: (...args) => {
      cooldownCalls.push(args);
      return { permitido: false };
    },
  });

  await assert.doesNotReject(handler(createContext(replies)));
  assert.equal(replies.length, 0);
  assert.equal(generateCalls, 0);
  assert.equal(memory.historyCalls.length, 0);
  assert.deepEqual(cooldownCalls, [[cooldownMap, 'chat-a', 1234, 8000]]);
});
