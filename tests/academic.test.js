import { test } from 'node:test';
import assert from 'node:assert/strict';
import { academicContextFor } from '../src/academic/catalog.js';
import {
  findAcademicGroupJid,
  normalizeGroupSubject,
  startAcademicReminders,
  shouldSendAcademicReminder,
} from '../src/services/academicReminders.js';

test('academic context is added only for relevant course questions', () => {
  assert.match(academicContextFor('Qual é o prazo da Somativa 2?'), /30\/11\/2026 às 23h59/);
  assert.match(academicContextFor('Como funciona o CRUD da atividade?'), /INSERT, SELECT, UPDATE e DELETE/);
  assert.equal(academicContextFor('Qual é o assunto da matéria de biologia?'), '');
  assert.equal(academicContextFor('Mila, me conta uma piada'), '');
});

test('academic reminder is due on the Brazil calendar day before the deadline', () => {
  const assignment = {
    dueDate: '2026-11-30',
    timeZone: 'America/Sao_Paulo',
  };

  assert.equal(shouldSendAcademicReminder(assignment, new Date('2026-11-29T11:59:00Z')), false);
  assert.equal(shouldSendAcademicReminder(assignment, new Date('2026-11-29T12:00:00Z')), true);
  assert.equal(shouldSendAcademicReminder(assignment, new Date('2026-11-28T12:00:00Z')), false);
  assert.equal(shouldSendAcademicReminder(assignment, new Date('2026-11-30T12:00:00Z')), false);
  assert.equal(shouldSendAcademicReminder(assignment, new Date('2026-11-30T11:59:00Z'), 0), false);
  assert.equal(shouldSendAcademicReminder(assignment, new Date('2026-11-30T12:00:00Z'), 0), true);
});

test('academic group matching handles punctuation and emoji but refuses ambiguous matches', () => {
  assert.equal(normalizeGroupSubject('PUCoders | Grupo T.I 💻'), 'pucoders grupo t i');
  assert.equal(findAcademicGroupJid({
    '120363000000000001@g.us': { subject: 'PUCoders | Grupo T.I 💻' },
    '120363000000000002@g.us': { subject: 'Outro grupo' },
  }, 'PUCoders | Grupo T.I 💻'), '120363000000000001@g.us');
  assert.equal(findAcademicGroupJid({
    '120363000000000001@g.us': { subject: 'PUCoders | Grupo T.I 💻' },
    '120363000000000002@g.us': { subject: 'PUCoders Grupo T.I' },
  }, 'PUCoders | Grupo T.I 💻'), null);
});

test('academic reminder sends once and records the send in Redis', async () => {
  const redis = new Map();
  const sentMessages = [];
  const assignment = {
    id: `test-reminder-${Date.now()}`,
    dueDate: '2026-11-30',
    dueTime: '23:59',
    timeZone: 'America/Sao_Paulo',
    reminderText: 'Reminder text',
  };
  const scheduler = startAcademicReminders({
    redisUrl: 'https://redis.example',
    redisToken: 'test-token',
    fetchImpl: async (_url, { body }) => {
      const [operation, key, value] = JSON.parse(body);
      let result = 'OK';
      if (operation === 'GET') result = redis.get(key) ?? null;
      if (operation === 'SET') {
        if (redis.has(key) && JSON.parse(body).includes('NX')) result = null;
        else redis.set(key, value);
      }
      return { ok: true, json: async () => ({ result }) };
    },
    assignments: [assignment],
    now: () => new Date('2026-11-29T12:00:00Z'),
    getGroupJid: async () => '120363000000000001@g.us',
    sendMessage: async (jid, text) => sentMessages.push({ jid, text }),
    checkIntervalMs: 60_000,
  });

  await scheduler.check();
  await scheduler.check();
  await scheduler.close();

  assert.deepEqual(sentMessages, [{ jid: '120363000000000001@g.us', text: 'Reminder text' }]);
});

test('due-day reminder sends on the morning of the deadline without reusing yesterday key', async () => {
  const redis = new Map();
  const sentMessages = [];
  const assignment = {
    id: `test-due-day-${Date.now()}`,
    dueDate: '2026-11-30',
    timeZone: 'America/Sao_Paulo',
    reminders: [{ id: 'due-day', daysBefore: 0, text: 'Today is the deadline' }],
  };
  redis.set(`bot-zap:academic:reminder:${assignment.id}:sent`, '1');
  const scheduler = startAcademicReminders({
    redisUrl: 'https://redis.example',
    redisToken: 'test-token',
    fetchImpl: async (_url, { body }) => {
      const args = JSON.parse(body);
      const [operation, key, value] = args;
      let result = 'OK';
      if (operation === 'GET') result = redis.get(key) ?? null;
      if (operation === 'SET') {
        if (redis.has(key) && args.includes('NX')) result = null;
        else redis.set(key, value);
      }
      return { ok: true, json: async () => ({ result }) };
    },
    assignments: [assignment],
    now: () => new Date('2026-11-30T12:00:00Z'),
    getGroupJid: async () => '120363000000000001@g.us',
    sendMessage: async (jid, text) => sentMessages.push({ jid, text }),
    checkIntervalMs: 60_000,
  });

  await scheduler.check();
  await scheduler.check();
  await scheduler.close();

  assert.deepEqual(sentMessages, [{ jid: '120363000000000001@g.us', text: 'Today is the deadline' }]);
  assert.equal(redis.has(`bot-zap:academic:reminder:${assignment.id}:sent`), true);
  assert.equal(redis.has(`bot-zap:academic:reminder:${assignment.id}:due-day:sent`), true);
});
