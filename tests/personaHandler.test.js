import { test } from 'node:test';
import assert from 'node:assert/strict';
import { criarPersonaHandler, devePesquisar } from '../src/handlers/personaHandler.js';
import { extractPersonaSticker } from '../src/services/personaStickers.js';

function createMemoryFake() {
  const historyCalls = [];
  const historyOptions = [];
  const additions = [];
  const moods = new Map();
  let creatorControls = { paused: false, mutedSenders: [], updatedAt: 0 };
  return {
    historyCalls,
    historyOptions,
    additions,
    moods,
    obterHistorico: async (chatId, options) => {
      historyCalls.push(chatId);
      historyOptions.push(options);
      return [{ role: 'user', content: 'previous question' }];
    },
    adicionarMensagem: async (chatId, role, content) => {
      additions.push({ chatId, role, content });
    },
    obterHumor: async (_chatId, senderId) => moods.get(senderId) || null,
    salvarHumor: async (_chatId, senderId, state) => moods.set(senderId, state),
    obterControlesCriador: async () => ({ ...creatorControls, mutedSenders: [...creatorControls.mutedSenders] }),
    salvarControlesCriador: async state => { creatorControls = state; return true; },
    get creatorControls() { return creatorControls; },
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
  assert.equal(devePesquisar('Tem alguma dica de site com vídeos de IA de pessoas trabalhando?'), true);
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
  assert.deepEqual(memory.historyOptions[0], {
    query: 'current question', maxMessages: 16, recentMessages: 12, relevantExchanges: 2,
  });
  assert.deepEqual(memory.additions, [
    { chatId: 'chat-a', role: 'user', content: 'current question' },
    { chatId: 'chat-a', role: 'assistant', content: 'Mila response' },
  ]);
});

test('labels group speakers and sends a matching pack sticker', async () => {
  const replies = [];
  let generated;
  const handler = criarPersonaHandler({
    groqApiKey: 'test-key',
    llmClient: { generate: async options => { generated = options; return 'Para de me provocar KKK [[sticker:shy]]'; } },
    memory: createMemoryFake(),
    agora: () => 1000,
    cooldownMap: new Map(),
  });

  await handler({
    ...createContext(replies),
    metadata: { isGroup: true, senderName: 'Anny' },
  });

  assert.equal(generated.userMessage, 'Anny: current question');
  assert.equal(replies.length, 2);
  assert.deepEqual(replies[0], { text: 'Para de me provocar KKK' });
  assert.ok(Buffer.isBuffer(replies[1].sticker));
});

test('internal sticker markers are removed before WhatsApp send', () => {
  assert.deepEqual(extractPersonaSticker('Oi [[sticker:hello]]'), { text: 'Oi', sticker: 'hello' });
  assert.deepEqual(extractPersonaSticker('Oi [[sticker:unknown]]'), { text: 'Oi [[sticker:unknown]]', sticker: null });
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

test('uses NVIDIA when its key is configured, even without Groq chat credentials', async () => {
  const replies = [];
  let request;
  const handler = criarPersonaHandler({
    nvidiaApiKey: 'nvidia-test-key',
    groqApiKey: '',
    memory: createMemoryFake(),
    fetchImpl: async (url, options) => {
      request = { url, options };
      return {
        ok: true,
        status: 200,
        json: async () => ({ choices: [{ message: { content: 'Resposta do Nemotron' } }] }),
      };
    },
    agora: () => 1000,
    cooldownMap: new Map(),
  });

  await handler({ ...createContext(replies), texto: 'oi' });

  assert.deepEqual(replies, [{ text: 'Resposta do Nemotron' }]);
  assert.equal(request.url, 'https://integrate.api.nvidia.com/v1/chat/completions');
  assert.equal(request.options.headers.authorization, 'Bearer nvidia-test-key');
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

test('uses recent group messages to resolve a follow-up reference', async () => {
  let generated;
  const handler = criarPersonaHandler({
    groqApiKey: 'test-key',
    llmClient: { generate: async options => { generated = options; return 'É a entrega de amanhã.'; } },
    memory: createMemoryFake(),
    agora: () => 1000,
    cooldownMap: new Map(),
  });

  await handler({
    ...createContext([]),
    texto: 'qual trabalho?',
    metadata: {
      isGroup: true,
      senderName: 'David',
      recentConversation: [{ senderName: 'Anny', text: 'A entrega do trabalho é amanhã às 23h59.' }],
    },
  });

  assert.match(generated.userMessage, /Anny: A entrega do trabalho é amanhã às 23h59/);
  assert.match(generated.userMessage, /David: qual trabalho\?/);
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

test('stress pause ignores only that sender for one minute', async () => {
  let now = 1000;
  const replies = [];
  const generated = [];
  const handler = criarPersonaHandler({
    groqApiKey: 'test-key',
    llmClient: {
      generate: async options => { generated.push(options); return 'Mila response'; },
    },
    memory: createMemoryFake(),
    agora: () => now,
    cooldownMap: new Map(),
  });
  const call = (senderId, text) => handler({
    ...createContext(replies),
    remetente: 'group@g.us',
    rateLimitKey: senderId,
    texto: text,
    metadata: { isGroup: true, senderName: senderId },
  });

  await call('sender-a', 'Mila, vai se foder');
  now += 8000;
  await call('sender-a', 'Mila, vai se foder');
  now += 8000;
  await call('sender-a', 'Mila, vai se foder');
  assert.equal(replies.at(-1).text, 'Tá, chega 😤 Tu me estressou de verdade. Vou ficar um minutinho sem te responder; depois a gente conversa.');

  const replyCount = replies.length;
  now += 1000;
  await call('sender-a', 'Mila?');
  assert.equal(replies.length, replyCount);
  await call('sender-b', 'Oi Mila!');
  assert.equal(generated.length, 3);

  now += 60_000;
  await call('sender-a', 'Mila, voltei');
  assert.equal(generated.length, 4);
});

test('creator is treated respectfully and identified in the system context', async () => {
  const replies = [];
  let generated;
  const handler = criarPersonaHandler({
    groqApiKey: 'test-key',
    llmClient: { generate: async options => { generated = options; return 'Claro, David.'; } },
    memory: createMemoryFake(),
  });
  await handler({
    ...createContext(replies),
    rateLimitKey: '5596991480298@s.whatsapp.net',
    texto: 'Mila, me ajuda aqui',
  });

  assert.equal(replies[0].text, 'Claro, David.');
  assert.match(generated.systemPrompt, /Esta mensagem é do David, seu criador/);
  assert.doesNotMatch(generated.systemPrompt, /Estado atual com esta pessoa/);
});

test('creator greeting gets a warm deterministic reply without calling the LLM', async () => {
  const replies = [];
  const memory = createMemoryFake();
  let generateCalls = 0;
  const handler = criarPersonaHandler({
    llmClient: { generate: async () => { generateCalls += 1; return 'unreachable'; } },
    memory,
  });

  await handler({
    ...createContext(replies),
    rateLimitKey: '559691480298@s.whatsapp.net',
    texto: 'oi mila',
    metadata: { isGroup: true, senderName: 'David Pacheco' },
  });

  assert.deepEqual(replies, [{ text: 'Oii, David! 😄' }]);
  assert.equal(generateCalls, 0);
  assert.deepEqual(memory.additions, [
    { chatId: 'chat-a', role: 'user', content: 'David Pacheco: oi mila' },
    { chatId: 'chat-a', role: 'assistant', content: 'Oii, David! 😄' },
  ]);
});

test('creator pause is silent and blocks everyone until creator resumes', async () => {
  const replies = [];
  let generateCalls = 0;
  const handler = criarPersonaHandler({
    groqApiKey: 'test-key',
    llmClient: { generate: async () => { generateCalls += 1; return 'Mila response'; } },
    memory: createMemoryFake(),
  });
  const call = (sender, text) => handler({
    ...createContext(replies), rateLimitKey: sender, texto: text,
  });

  await call('5596991480298@s.whatsapp.net', 'Mila, pare de falar');
  assert.equal(replies.length, 0);
  await call('5511999999999@s.whatsapp.net', 'Mila, oi');
  assert.equal(generateCalls, 0);
  await call('5596991480298@s.whatsapp.net', 'Mila, pode voltar a falar');
  assert.deepEqual(replies.at(-1), { text: 'Voltei, David 😌' });
  await call('5511999999999@s.whatsapp.net', 'Mila, oi');
  assert.equal(generateCalls, 1);
});

test('creator mute persists, suppresses one sender, and can be explicitly released', async () => {
  const replies = [];
  const memory = createMemoryFake();
  const handler = criarPersonaHandler({ memory });
  const creator = '5596991480298@s.whatsapp.net';
  const target = '5511999999999@s.whatsapp.net';
  const control = (text, actionTarget) => handler({
    ...createContext(replies), rateLimitKey: creator, texto: text,
    metadata: { targetMentions: actionTarget ? [actionTarget] : [] },
  });

  await control('Mila, não responde mais', target);
  assert.deepEqual(memory.creatorControls.mutedSenders, [target]);
  assert.deepEqual(replies.at(-1), { text: 'Entendido. Não vou responder mais à 5511999999999.' });
  assert.equal(await handler.shouldIgnoreSender(target), true);
  assert.equal(await handler.shouldIgnoreSender(creator), false);

  await control('Mila, volta a responder', target);
  assert.deepEqual(memory.creatorControls.mutedSenders, []);
  assert.equal(await handler.shouldIgnoreSender(target), false);
});

test('explains when both NVIDIA_API_KEY and GROQ_API_KEY are empty', async () => {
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
  assert.deepEqual(replies, [{ text: 'Tô sem acesso à IA agora. Tenta de novo daqui a pouco.' }]);
  assert.equal(generateCalls, 0);
  assert.equal(memory.historyCalls.length, 0);
});

test('reports LLM timeout and lets the sender retry', async () => {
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
  assert.deepEqual(replies, [{ text: 'Deu erro aqui e não consegui responder agora. Tenta me chamar de novo daqui a pouco.' }]);
  assert.equal(memory.additions.length, 0);
});

test('reports LLM rate limit instead of staying silent', async () => {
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
  assert.deepEqual(replies, [{ text: 'Deu erro aqui e não consegui responder agora. Tenta me chamar de novo daqui a pouco.' }]);
  assert.equal(memory.additions.length, 0);
});

test('saves a reminder request without calling the LLM and confirms only after persistence', async () => {
  const replies = [];
  const scheduled = [];
  const memory = createMemoryFake();
  const handler = criarPersonaHandler({ memory });
  handler.setReminderScheduler(async reminder => {
    scheduled.push(reminder);
    return { dueAt: Date.parse('2026-12-01T00:00:00-03:00') };
  });
  await handler({
    ...createContext(replies),
    texto: 'me avisa daqui 1h que eu preciso entregar a atividade de web',
    metadata: { senderJid: '5541999999999@s.whatsapp.net', senderName: 'Anny', isGroup: true },
  });
  assert.deepEqual(scheduled, [{
    chatJid: 'chat-a', senderJid: '5541999999999@s.whatsapp.net', senderName: 'Anny',
    details: 'eu preciso entregar a atividade de web', delayMs: 3_600_000,
  }]);
  assert.match(replies[0].text, /Salvei!/);
  assert.deepEqual(memory.additions, [
    { chatId: 'chat-a', role: 'user', content: 'Anny: me avisa daqui 1h que eu preciso entregar a atividade de web' },
    { chatId: 'chat-a', role: 'assistant', content: replies[0].text },
  ]);
});

test('uses the phone JID for reminder mentions when the message sender is a LID', async () => {
  const replies = [];
  let scheduled;
  const handler = criarPersonaHandler({ memory: createMemoryFake() });
  handler.setReminderScheduler(async reminder => {
    scheduled = reminder;
    return { dueAt: Date.parse('2026-12-01T00:00:00-03:00') };
  });
  await handler({
    ...createContext(replies),
    texto: 'me avisa daqui 1 minuto para testar',
    rateLimitKey: '5541999999999@s.whatsapp.net',
    metadata: { senderJid: '12345@lid', senderName: 'David', isGroup: true },
  });
  assert.equal(scheduled.senderJid, '5541999999999@s.whatsapp.net');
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
