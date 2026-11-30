import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseReminderRequest, startPersonalReminders } from '../src/services/personalReminders.js';

test('parses natural language reminders and asks for missing fields', () => {
  assert.deepEqual(parseReminderRequest('me avisa daqui 1h que eu preciso entregar a atividade de web'), {
    intent: true, delayMs: 3_600_000, details: 'eu preciso entregar a atividade de web',
  });
  assert.deepEqual(parseReminderRequest('Mila, me lembra em 30 minutos buscar o pacote'), {
    intent: true, delayMs: 1_800_000, details: 'buscar o pacote',
  });
  assert.deepEqual(parseReminderRequest('Mila, dá boa tarde pra todo mundo daqui 2 minutos, por favor?'), {
    intent: true, delayMs: 120_000, details: 'boa tarde pra todo mundo',
  });
  assert.deepEqual(parseReminderRequest('Daqui um minuto diga que eu estava certo'), {
    intent: true, delayMs: 60_000, details: 'eu estava certo',
  });
  assert.deepEqual(parseReminderRequest('lembrete: Daniel eu estava certo daqui 1 minuto'), {
    intent: true, delayMs: 60_000, details: 'Daniel eu estava certo',
  });
  assert.equal(parseReminderRequest('me avisa para estudar').error, 'time');
  assert.equal(parseReminderRequest('Você pode agendar um evento?').error, 'time');
  assert.equal(parseReminderRequest('me lembra daqui 1h').error, 'details');
  assert.equal(parseReminderRequest('me avisa daqui 31 dias estudar').error, 'range');
  assert.equal(parseReminderRequest('Mila, me ajuda com isso'), null);
});

test('persists a future reminder in Upstash until its due time', async () => {
  const zset = new Map();
  const keys = new Map();
  const sent = [];
  const now = 1_800_000_000_000;
  const scheduler = startPersonalReminders({
    redisUrl: 'https://redis.example',
    redisToken: 'test-token',
    now: () => now,
    checkIntervalMs: 60_000,
    fetchImpl: async (_url, { body }) => {
      const args = JSON.parse(body);
      const [op, key, ...rest] = args;
      let result = 'OK';
      if (op === 'ZCARD') result = zset.size;
      if (op === 'ZADD') { zset.set(rest[1], Number(rest[0])); result = 1; }
      if (op === 'ZRANGEBYSCORE') result = [...zset.entries()].filter(([, score]) => score <= Number(rest[1]))
        .sort((a, b) => a[1] - b[1]).slice(Number(rest[3]), Number(rest[3]) + Number(rest[4])).map(([member]) => member);
      if (op === 'SET') {
        if (args.includes('NX') && keys.has(key)) result = null;
        else keys.set(key, rest[0]);
      }
      if (op === 'ZREM') result = zset.delete(rest[0]) ? 1 : 0;
      if (op === 'EVAL') { keys.delete(rest.at(-2)); result = 1; }
      return { ok: true, json: async () => ({ result }) };
    },
    sendMessage: async (jid, content) => sent.push({ jid, content }),
  });

  const reminder = await scheduler.schedule({
    chatJid: '120363000000000001@g.us',
    senderJid: '5541999999999@s.whatsapp.net',
    senderName: 'Anny', details: 'entregar a atividade', delayMs: 60_000,
  });
  assert.equal(reminder.dueAt, now + 60_000);
  assert.equal(zset.size, 1);
  await scheduler.check();
  assert.equal(sent.length, 0);
  await scheduler.close();
});

test('sends the due reminder with a WhatsApp mention and removes it from the queue', async () => {
  const zset = new Map();
  const keys = new Map();
  const sent = [];
  const now = 1_800_000_000_000;
  const scheduler = startPersonalReminders({
    redisUrl: 'https://redis.example', redisToken: 'test-token', now: () => now,
    fetchImpl: async (_url, { body }) => {
      const args = JSON.parse(body); const [op, key, ...rest] = args; let result = 'OK';
      if (op === 'ZCARD') result = zset.size;
      if (op === 'ZADD') { zset.set(rest[1], Number(rest[0])); result = 1; }
      if (op === 'ZRANGEBYSCORE') result = [...zset.entries()].filter(([, score]) => score <= Number(rest[1]))
        .sort((a, b) => a[1] - b[1]).slice(Number(rest[3]), Number(rest[3]) + Number(rest[4])).map(([member]) => member);
      if (op === 'SET') { if (args.includes('NX') && keys.has(key)) result = null; else keys.set(key, rest[0]); }
      if (op === 'ZREM') result = zset.delete(rest[0]) ? 1 : 0;
      if (op === 'EVAL') { keys.delete(rest.at(-2)); result = 1; }
      return { ok: true, json: async () => ({ result }) };
    },
    sendMessage: async (jid, content) => sent.push({ jid, content }),
  });
  await scheduler.schedule({
    chatJid: '120363000000000001@g.us', senderJid: '5541999999999@s.whatsapp.net',
    senderName: 'Anny', details: 'entregar a atividade', delayMs: 60_000,
  });
  // Force due time without changing the persisted score.
  const [member] = zset.keys();
  zset.set(member, now - 1);
  await scheduler.check();
  await scheduler.close();
  assert.deepEqual(sent, [{
    jid: '120363000000000001@g.us',
    content: { text: '@5541999999999 lembrete: entregar a atividade', mentions: ['5541999999999@s.whatsapp.net'] },
  }]);
  assert.equal(zset.size, 0);
});
