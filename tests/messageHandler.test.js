import { test } from 'node:test';
import assert from 'node:assert/strict';
import { TaskQueue } from '../src/services/taskQueue.js';
import { criarMessageHandler } from '../src/handlers/messageHandler.js';

function makeSock() {
  return {
    ev: { on: () => {} },
    sendMessage: async () => ({ key: { id: 'sent-1' } }),
  };
}

const tick = () => new Promise(resolve => setTimeout(resolve, 50));

function handlerSetup({ botJids = [], maxLote = 15, delayMs = 0 } = {}) {
  const commands = new Map();
  const calls = [];
  commands.set('!fig', {
    nome: 'fig',
    run: async (ctx) => {
      calls.push({ comando: ctx.comando, remetente: ctx.remetente });
      await ctx.reply({ text: 'ok' });
    },
  });
  const sock = makeSock();
  const fila = new TaskQueue({ delayMs, maxBatchSize: maxLote });
  const handler = criarMessageHandler({ sock, comandos: commands, fila, botJids, maxLote });
  return { handler, calls, fila };
}

test('handler accepts append event and executes command when fromMe is true', async () => {
  const { handler, calls } = handlerSetup();

  await handler({
    type: 'append',
    messages: [
      {
        key: { remoteJid: '5541999999999@s.whatsapp.net', id: 'msg-1', fromMe: true },
        message: { conversation: '!fig' },
      },
    ],
  });
  await tick();

  assert.deepEqual(calls, [
    { comando: 'fig', remetente: '5541999999999@s.whatsapp.net' },
  ]);
});

test('handler executes append event when fromMe is false', async () => {
  const { handler, calls } = handlerSetup();

  await handler({
    type: 'append',
    messages: [
      {
        key: { remoteJid: '5541999999999@s.whatsapp.net', id: 'msg-2', fromMe: false },
        message: { conversation: '!fig' },
      },
    ],
  });
  await tick();

  assert.deepEqual(calls, [
    { comando: 'fig', remetente: '5541999999999@s.whatsapp.net' },
  ]);
});

test('handler ignores append event when key.id was already sent by the bot (anti-loop)', async () => {
  const { handler, calls } = handlerSetup();

  await handler({
    type: 'append',
    messages: [
      {
        key: { remoteJid: '5541999999999@s.whatsapp.net', id: 'msg-orig', fromMe: true },
        message: { conversation: '!fig' },
      },
    ],
  });
  await tick();
  assert.equal(calls.length, 1);

  await handler({
    type: 'append',
    messages: [
      {
        key: { remoteJid: '5541999999999@s.whatsapp.net', id: 'sent-1', fromMe: true },
        message: { conversation: '!fig' },
      },
    ],
  });
  await tick();

  assert.equal(calls.length, 1);
});

test('handler executes command from imageMessage inside deviceSentMessage.message (fromMe=true)', async () => {
  const { handler, calls } = handlerSetup();

  await handler({
    type: 'notify',
    messages: [
      {
        key: { remoteJid: '5541999999999@lid', id: 'msg-1', fromMe: true },
        message: {
          deviceSentMessage: {
            message: {
              imageMessage: { caption: '!fig' },
            },
          },
        },
      },
    ],
  });
  await tick();

  assert.deepEqual(calls, [
    { comando: 'fig', remetente: '5541999999999@lid' },
  ]);
});

test('handler executes command from conversation inside ephemeralMessage.message', async () => {
  const { handler, calls } = handlerSetup();

  await handler({
    type: 'notify',
    messages: [
      {
        key: { remoteJid: '5541999999999@s.whatsapp.net', id: 'msg-2', fromMe: false },
        message: {
          ephemeralMessage: {
            message: {
              conversation: '!fig',
            },
          },
        },
      },
    ],
  });
  await tick();

  assert.deepEqual(calls, [
    { comando: 'fig', remetente: '5541999999999@s.whatsapp.net' },
  ]);
});

test('handler ignores event without message (keys=vazio) without rate limit or error', async () => {
  const { handler, calls } = handlerSetup();

  await handler({
    type: 'notify',
    messages: [
      { key: { remoteJid: '5541999999999@s.whatsapp.net', id: 'msg-3', fromMe: false } },
      { key: { remoteJid: '5541999999999@s.whatsapp.net', id: 'msg-4', fromMe: false } },
    ],
  });
  await tick();

  assert.deepEqual(calls, []);
});
