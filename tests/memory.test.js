import { test } from 'node:test';
import assert from 'node:assert/strict';
import { criarMemoriaPersona } from '../src/services/memory.js';

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const flush = () => new Promise(resolve => setImmediate(resolve));

test('local memory isolates chats and never uses network without Redis', async () => {
  let networkCalls = 0;
  const memory = criarMemoriaPersona({
    fetchImpl: async () => {
      networkCalls += 1;
      throw new Error('Network must not be used without Redis');
    },
  });

  await memory.adicionarMensagem('chat-a', 'user', '  hello  ');
  await memory.adicionarMensagem('chat-a', 'assistant', 'answer');
  await memory.adicionarMensagem('chat-b', 'user', 'other chat');

  assert.deepEqual(await memory.obterHistorico('chat-a'), [
    { role: 'user', content: 'hello' },
    { role: 'assistant', content: 'answer' },
  ]);
  assert.deepEqual(await memory.obterHistorico('chat-b'), [
    { role: 'user', content: 'other chat' },
  ]);
  assert.equal(networkCalls, 0);
  await memory.fechar();
});

test('local history expires at the injected TTL boundary', async () => {
  let now = 1000;
  const memory = criarMemoriaPersona({
    ttlSeconds: 2,
    agora: () => now,
  });

  await memory.adicionarMensagem('chat-a', 'user', 'before expiry');
  now = 2999;
  assert.deepEqual(await memory.obterHistorico('chat-a'), [
    { role: 'user', content: 'before expiry' },
  ]);

  now = 3000;
  assert.deepEqual(await memory.obterHistorico('chat-a'), []);
  await memory.fechar();
});

test('local LRU evicts the least recently used chat', async () => {
  const memory = criarMemoriaPersona({ maxLocalChats: 2 });

  await memory.adicionarMensagem('chat-a', 'user', 'A');
  await memory.adicionarMensagem('chat-b', 'user', 'B');
  assert.equal((await memory.obterHistorico('chat-a')).length, 1);
  await memory.adicionarMensagem('chat-c', 'user', 'C');

  assert.deepEqual(await memory.obterHistorico('chat-a'), [
    { role: 'user', content: 'A' },
  ]);
  assert.deepEqual(await memory.obterHistorico('chat-b'), []);
  assert.deepEqual(await memory.obterHistorico('chat-c'), [
    { role: 'user', content: 'C' },
  ]);
  await memory.fechar();
});

test('local history caps messages and returns defensive copies', async () => {
  const memory = criarMemoriaPersona({ maxMessages: 2 });

  await memory.adicionarMensagem('chat-a', 'user', 'first');
  await memory.adicionarMensagem('chat-a', 'assistant', 'second');
  await memory.adicionarMensagem('chat-a', 'user', 'third');

  const history = await memory.obterHistorico('chat-a');
  assert.deepEqual(history, [
    { role: 'assistant', content: 'second' },
    { role: 'user', content: 'third' },
  ]);

  history[0].content = 'changed';
  history.push({ role: 'user', content: 'extra' });
  assert.deepEqual(await memory.obterHistorico('chat-a'), [
    { role: 'assistant', content: 'second' },
    { role: 'user', content: 'third' },
  ]);
  await memory.fechar();
});

test('history retrieval keeps the recent chat and brings back a matching older exchange', async () => {
  const memory = criarMemoriaPersona({ maxMessages: 60 });
  await memory.adicionarMensagem('chat-a', 'user', 'Qual o prazo da Somativa 2 de programação web?');
  await memory.adicionarMensagem('chat-a', 'assistant', 'A entrega é amanhã às 23h59.');
  for (let index = 0; index < 14; index += 1) {
    await memory.adicionarMensagem('chat-a', index % 2 ? 'assistant' : 'user', `conversa casual ${index}`);
  }

  const history = await memory.obterHistorico('chat-a', {
    query: 'qual trabalho vence amanhã, Somativa 2?',
    maxMessages: 16,
    recentMessages: 12,
    relevantExchanges: 2,
  });

  assert.equal(history.length, 14);
  assert.match(history[0].content, /Somativa 2/);
  assert.match(history[1].content, /23h59/);
  assert.match(history.at(-1).content, /casual 13/);
  await memory.fechar();
});

test('REST backend uses the persona prefix and TTL for set get and delete', async () => {
  const storage = new Map();
  const calls = [];
  const now = 5000;
  const fetchImpl = async (url, options) => {
    const command = JSON.parse(options.body);
    calls.push({ url, options, command });
    let result;
    if (command[0] === 'SET') {
      storage.set(command[1], command[2]);
      result = 'OK';
    } else if (command[0] === 'GET') {
      result = storage.get(command[1]) ?? null;
    } else if (command[0] === 'DEL') {
      result = storage.delete(command[1]) ? 1 : 0;
    } else {
      throw new Error(`Unexpected command: ${command[0]}`);
    }
    return { ok: true, json: async () => ({ result }) };
  };
  const memory = criarMemoriaPersona({
    redisUrl: 'https://redis.example.com/',
    redisToken: 'test-token',
    ttlSeconds: 60,
    agora: () => now,
    fetchImpl,
  });
  const key = 'bot-zap:persona:history:chat-a';

  await memory.adicionarMensagem('chat-a', 'user', 'hello');
  assert.deepEqual(calls[0].command, [
    'SET',
    key,
    JSON.stringify([{ role: 'user', content: 'hello' }]),
    'EX',
    '60',
  ]);
  assert.equal(calls[0].url, 'https://redis.example.com');
  assert.equal(calls[0].options.headers.authorization, 'Bearer test-token');

  assert.deepEqual(await memory.obterHistorico('chat-a'), [
    { role: 'user', content: 'hello' },
  ]);
  assert.deepEqual(calls[1].command, ['GET', key]);

  await memory.limparHistorico('chat-a');
  assert.deepEqual(calls[2].command, ['DEL', key]);
  assert.equal(storage.has(key), false);
  assert.deepEqual(await memory.obterHistorico('chat-a'), []);
  await memory.fechar();
});

test('mood state persists per sender with an expiry and is cached locally', async () => {
  const storage = new Map();
  const calls = [];
  const fetchImpl = async (_url, options) => {
    const command = JSON.parse(options.body);
    calls.push(command);
    if (command[0] === 'SET') storage.set(command[1], command[2]);
    const result = command[0] === 'GET' ? storage.get(command[1]) ?? null : 'OK';
    return { ok: true, json: async () => ({ result }) };
  };
  const memory = criarMemoriaPersona({
    redisUrl: 'https://redis.example.com',
    redisToken: 'test-token',
    redisPrefix: 'bot-zap:persona:',
    moodTtlSeconds: 3600,
    fetchImpl,
  });
  const mood = { joy: 55, stress: 30, affection: 47, blockedUntil: 70_000, updatedAt: 10_000 };

  await memory.salvarHumor('group-a@g.us', 'sender@s.whatsapp.net', mood);
  assert.deepEqual(calls[0], [
    'SET', 'bot-zap:persona:mood:sender%40s.whatsapp.net', JSON.stringify(mood), 'EX', '3600',
  ]);
  assert.deepEqual(await memory.obterHumor('group-b@g.us', 'sender@s.whatsapp.net'), mood);
  assert.equal(calls.length, 1, 'the local cache avoids an extra Redis read');
  await memory.fechar();
});

test('creator pause and muted senders persist in Redis without expiring', async () => {
  const storage = new Map();
  const calls = [];
  const fetchImpl = async (_url, options) => {
    const command = JSON.parse(options.body);
    calls.push(command);
    if (command[0] === 'SET') storage.set(command[1], command[2]);
    const result = command[0] === 'GET' ? storage.get(command[1]) ?? null : 'OK';
    return { ok: true, json: async () => ({ result }) };
  };
  const createMemory = () => criarMemoriaPersona({
    redisUrl: 'https://redis.example.com', redisToken: 'test-token',
    redisPrefix: 'bot-zap:persona:', fetchImpl,
  });
  const memory = createMemory();
  const controls = {
    paused: true,
    mutedSenders: ['5511999999999:7@s.whatsapp.net'],
    updatedAt: 1234,
  };
  assert.equal(await memory.salvarControlesCriador(controls), true);
  assert.deepEqual(calls[0], [
    'SET', 'bot-zap:persona:creator-controls', JSON.stringify({
      ...controls, mutedSenders: ['5511999999999@s.whatsapp.net'],
    }),
  ]);
  await memory.fechar();

  const reloadedMemory = createMemory();
  assert.deepEqual(await reloadedMemory.obterControlesCriador(), {
    ...controls, mutedSenders: ['5511999999999@s.whatsapp.net'],
  });
  assert.deepEqual(calls[1], ['GET', 'bot-zap:persona:creator-controls']);
  await reloadedMemory.fechar();
});

test('REST failures retain local history without throwing', async () => {
  const memory = criarMemoriaPersona({
    redisUrl: 'https://redis.example.com',
    redisToken: 'test-token',
    fetchImpl: async () => {
      throw new Error('REST unavailable');
    },
  });

  await assert.doesNotReject(
    memory.adicionarMensagem('chat-a', 'user', 'retained locally')
  );
  assert.deepEqual(await memory.obterHistorico('chat-a'), [
    { role: 'user', content: 'retained locally' },
  ]);
  await memory.fechar();
});

test('TCP backend uses the injected client and closes it', async () => {
  const storage = new Map();
  const calls = [];
  let quitCalls = 0;
  const redisClient = {
    status: 'ready',
    on() {},
    async call(...command) {
      calls.push(command);
      if (command[0] === 'SET') {
        storage.set(command[1], command[2]);
        return 'OK';
      }
      if (command[0] === 'GET') return storage.get(command[1]) ?? null;
      if (command[0] === 'DEL') return storage.delete(command[1]) ? 1 : 0;
      throw new Error(`Unexpected command: ${command[0]}`);
    },
    async quit() {
      quitCalls += 1;
      this.status = 'end';
    },
  };
  const memory = criarMemoriaPersona({
    redisUrl: 'redis://redis.internal:6379',
    redisClient,
    ttlSeconds: 90,
    agora: () => 1000,
  });
  const key = 'bot-zap:persona:history:chat-tcp';

  await memory.adicionarMensagem('chat-tcp', 'user', 'over TCP');
  assert.deepEqual(await memory.obterHistorico('chat-tcp'), [
    { role: 'user', content: 'over TCP' },
  ]);
  await memory.limparHistorico('chat-tcp');
  await memory.fechar();
  await memory.fechar();

  assert.deepEqual(calls.map(call => call[0]), ['SET', 'GET', 'DEL']);
  assert.deepEqual(calls[0], [
    'SET',
    key,
    JSON.stringify([{ role: 'user', content: 'over TCP' }]),
    'EX',
    '90',
  ]);
  assert.equal(storage.has(key), false);
  assert.equal(quitCalls, 1);
});

test('same chat writes are serialized in call order', async () => {
  const firstResponse = deferred();
  const secondResponse = deferred();
  const calls = [];
  const memory = criarMemoriaPersona({
    redisUrl: 'https://redis.example.com',
    redisToken: 'test-token',
    fetchImpl: (_url, options) => {
      calls.push(JSON.parse(options.body));
      const response = calls.length === 1 ? firstResponse : secondResponse;
      return response.promise.then(() => ({
        ok: true,
        json: async () => ({ result: 'OK' }),
      }));
    },
  });

  const firstWrite = memory.adicionarMensagem('chat-a', 'user', 'first');
  await flush();
  const secondWrite = memory.adicionarMensagem('chat-a', 'user', 'second');
  await flush();
  const callsBeforeRelease = calls.length;

  firstResponse.resolve();
  await flush();
  const callsAfterFirstRelease = calls.length;
  secondResponse.resolve();
  await firstWrite;
  await secondWrite;
  await memory.fechar();

  assert.equal(callsBeforeRelease, 1);
  assert.equal(callsAfterFirstRelease, 2);
  assert.deepEqual(JSON.parse(calls[0][2]), [
    { role: 'user', content: 'first' },
  ]);
  assert.deepEqual(JSON.parse(calls[1][2]), [
    { role: 'user', content: 'first' },
    { role: 'user', content: 'second' },
  ]);
});

test('different chats start remote writes independently', async () => {
  const responses = [deferred(), deferred()];
  const calls = [];
  const memory = criarMemoriaPersona({
    redisUrl: 'https://redis.example.com',
    redisToken: 'test-token',
    fetchImpl: (_url, options) => {
      calls.push(JSON.parse(options.body));
      return responses[calls.length - 1].promise.then(() => ({
        ok: true,
        json: async () => ({ result: 'OK' }),
      }));
    },
  });

  const firstWrite = memory.adicionarMensagem('chat-a', 'user', 'A');
  const secondWrite = memory.adicionarMensagem('chat-b', 'user', 'B');
  await flush();
  const pendingCalls = calls.length;
  responses.forEach(response => response.resolve());
  await firstWrite;
  await secondWrite;
  await memory.fechar();

  assert.equal(pendingCalls, 2);
  assert.deepEqual(calls.map(call => call[1]), [
    'bot-zap:persona:history:chat-a',
    'bot-zap:persona:history:chat-b',
  ]);
});

test('dirty local history wins over stale remote reads', async () => {
  const memory = criarMemoriaPersona({
    redisUrl: 'https://redis.example.com',
    redisToken: 'test-token',
    fetchImpl: async (_url, options) => {
      const [command] = JSON.parse(options.body);
      if (command === 'SET') throw new Error('Write unavailable');
      if (command === 'GET') {
        return {
          ok: true,
          json: async () => ({
            result: JSON.stringify([{ role: 'user', content: 'stale old message' }]),
          }),
        };
      }
      throw new Error(`Unexpected command: ${command}`);
    },
  });

  await memory.adicionarMensagem('chat-a', 'user', 'new local message');
  assert.deepEqual(await memory.obterHistorico('chat-a'), [
    { role: 'user', content: 'new local message' },
  ]);
  await memory.fechar();
});

test('an older write cannot mark a newer revision clean', async () => {
  const firstResponse = deferred();
  const secondResponse = deferred();
  const storage = new Map();
  const setCalls = [];
  let notifySecondSet;
  const secondSetStarted = new Promise(resolve => {
    notifySecondSet = resolve;
  });
  const memory = criarMemoriaPersona({
    redisUrl: 'https://redis.example.com',
    redisToken: 'test-token',
    fetchImpl: (_url, options) => {
      const command = JSON.parse(options.body);
      if (command[0] === 'SET') {
        setCalls.push(command);
        const response = setCalls.length === 1 ? firstResponse : secondResponse;
        if (setCalls.length === 2) notifySecondSet();
        return response.promise.then(() => {
          storage.set(command[1], command[2]);
          return { ok: true, json: async () => ({ result: 'OK' }) };
        });
      }
      if (command[0] === 'GET') {
        return Promise.resolve({
          ok: true,
          json: async () => ({ result: storage.get(command[1]) ?? null }),
        });
      }
      throw new Error(`Unexpected command: ${command[0]}`);
    },
  });

  const firstWrite = memory.adicionarMensagem('chat-a', 'user', 'first');
  await flush();
  const secondWrite = memory.adicionarMensagem('chat-a', 'user', 'second');
  await flush();
  firstResponse.resolve();
  await secondSetStarted;

  const historyDuringSecondWrite = await memory.obterHistorico('chat-a');
  secondResponse.resolve();
  await firstWrite;
  await secondWrite;
  await memory.fechar();

  assert.deepEqual(historyDuringSecondWrite, [
    { role: 'user', content: 'first' },
    { role: 'user', content: 'second' },
  ]);
  assert.equal(setCalls.length, 2);
});

test('a pending delete tombstone prevents stale reads from resurrecting history', async () => {
  const deleteResponse = deferred();
  const storage = new Map();
  let notifyDelete;
  const deleteStarted = new Promise(resolve => {
    notifyDelete = resolve;
  });
  const memory = criarMemoriaPersona({
    redisUrl: 'https://redis.example.com',
    redisToken: 'test-token',
    fetchImpl: (_url, options) => {
      const command = JSON.parse(options.body);
      if (command[0] === 'SET') {
        storage.set(command[1], command[2]);
        return Promise.resolve({ ok: true, json: async () => ({ result: 'OK' }) });
      }
      if (command[0] === 'GET') {
        return Promise.resolve({
          ok: true,
          json: async () => ({ result: storage.get(command[1]) ?? null }),
        });
      }
      if (command[0] === 'DEL') {
        notifyDelete();
        return deleteResponse.promise.then(() => {
          storage.delete(command[1]);
          return { ok: true, json: async () => ({ result: 1 }) };
        });
      }
      throw new Error(`Unexpected command: ${command[0]}`);
    },
  });

  await memory.adicionarMensagem('chat-a', 'user', 'old remote message');
  const clearing = memory.limparHistorico('chat-a');
  await deleteStarted;
  const historyDuringDelete = await memory.obterHistorico('chat-a');

  deleteResponse.resolve();
  await clearing;
  const historyAfterDelete = await memory.obterHistorico('chat-a');
  await memory.fechar();

  assert.deepEqual(historyDuringDelete, []);
  assert.deepEqual(historyAfterDelete, []);
  assert.equal(storage.size, 0);
});

test('a failed delete keeps a tombstone against stale remote history', async () => {
  const storage = new Map();
  const memory = criarMemoriaPersona({
    redisUrl: 'https://redis.example.com',
    redisToken: 'test-token',
    fetchImpl: async (_url, options) => {
      const command = JSON.parse(options.body);
      if (command[0] === 'SET') {
        storage.set(command[1], command[2]);
        return { ok: true, json: async () => ({ result: 'OK' }) };
      }
      if (command[0] === 'GET') {
        return {
          ok: true,
          json: async () => ({ result: storage.get(command[1]) ?? null }),
        };
      }
      if (command[0] === 'DEL') throw new Error('Delete unavailable');
      throw new Error(`Unexpected command: ${command[0]}`);
    },
  });

  await memory.adicionarMensagem('chat-a', 'user', 'stale remote message');
  await assert.doesNotReject(memory.limparHistorico('chat-a'));
  assert.deepEqual(await memory.obterHistorico('chat-a'), []);
  assert.equal(storage.size, 1);
  await memory.fechar();
});
