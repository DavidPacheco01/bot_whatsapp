import { test } from 'node:test';
import assert from 'node:assert/strict';
import { TaskQueue } from '../src/services/taskQueue.js';
import { criarMessageHandler, setFallbackMessageHandler } from '../src/handlers/messageHandler.js';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';

function makeSock() {
  return {
    ev: { on: () => {} },
    sendMessage: async () => ({ key: { id: 'sent-1' } }),
  };
}

const tick = () => new Promise(resolve => setTimeout(resolve, 50));

function handlerSetup({ botJids = [], maxLote = 15, delayMs = 0, onFallbackMessage, shouldIgnoreSender } = {}) {
  const commands = new Map();
  const calls = [];
  const fallbackCalls = [];
  commands.set('!fig', {
    nome: 'fig',
    run: async (ctx) => {
      calls.push({ comando: ctx.comando, remetente: ctx.remetente });
      await ctx.reply({ text: 'ok' });
    },
  });
  const sock = makeSock();
  const fila = new TaskQueue({ delayMs, maxBatchSize: maxLote });
  const handler = criarMessageHandler({ sock, comandos: commands, fila, botJids, maxLote, onFallbackMessage, shouldIgnoreSender });
  return { handler, calls, fila, fallbackCalls };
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

test('handler processes larger append batches and deduplicates repeated message IDs', async () => {
  const { handler, calls } = handlerSetup();
  const messages = [1, 2, 3].map(index => ({
    key: { remoteJid: `55419999999${index}@s.whatsapp.net`, id: `batch-${index}`, fromMe: false },
    message: { conversation: '!fig' },
  }));
  await handler({ type: 'append', messages });
  await tick();
  await handler({ type: 'notify', messages });
  await tick();
  assert.equal(calls.length, 3);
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

test('handler sendTo registers outgoing message IDs for anti-loop protection', async () => {
  const { handler, calls } = handlerSetup();

  await handler.sendTo('5541999999999@s.whatsapp.net', '!fig');
  await handler({
    type: 'notify',
    messages: [{
      key: { remoteJid: '5541999999999@s.whatsapp.net', id: 'sent-1', fromMe: true },
      message: { conversation: '!fig' },
    }],
  });
  await tick();

  assert.equal(calls.length, 0);
});

test('handler sendTo stores proactive text in the persona chat history', async () => {
  const remembered = [];
  const { handler } = handlerSetup();
  setFallbackMessageHandler(Object.assign(async () => {}, {
    rememberAssistantMessage: async (chatId, text) => remembered.push({ chatId, text }),
  }));

  await handler.sendTo('group@g.us', 'Reminder');
  setFallbackMessageHandler(async () => {});

  assert.deepEqual(remembered, [{ chatId: 'group@g.us', text: 'Reminder' }]);
});

test('recognizes replies to its recent outgoing message by quoted stanza ID', async () => {
  const botJid = '5511777777777@s.whatsapp.net';
  const contexts = [];
  const { handler } = handlerSetup({
    onFallbackMessage: async ctx => contexts.push(ctx),
  });
  await handler.sendTo('120363000000000000@g.us', 'Assignment reminder');
  const message = {
    key: {
      remoteJid: '120363000000000000@g.us',
      participant: '5511999999999@s.whatsapp.net',
      id: 'reply-1',
      fromMe: false,
    },
    message: {
      extendedTextMessage: {
        text: 'que trabalho?',
        contextInfo: {
          stanzaId: 'sent-1',
          participant: botJid,
          quotedMessage: { conversation: 'Assignment reminder' },
        },
      },
    },
  };

  await handler({ type: 'notify', messages: [message] });

  assert.equal(contexts.length, 1);
  assert.equal(contexts[0].texto, 'que trabalho?');
  assert.equal(contexts[0].metadata.isReplyToBot, true);
  assert.equal(contexts[0].metadata.quotedText, 'Assignment reminder');
});

test('recognizes replies to a Mila persona sticker even when the creator sent it', async () => {
  const sticker = await readFile(new URL('../assets/stickers/17_peek.webp', import.meta.url));
  const stickerHash = createHash('sha256').update(sticker).digest();
  const contexts = [];
  const { handler } = handlerSetup({ onFallbackMessage: async ctx => contexts.push(ctx) });

  await handler({
    type: 'notify',
    messages: [{
      key: {
        remoteJid: '120363000000000000@g.us',
        participant: '5511999999999@s.whatsapp.net',
        id: 'reply-to-mila-sticker',
        fromMe: false,
      },
      message: {
        extendedTextMessage: {
          text: 'E aí, tava com raiva?',
          contextInfo: {
            stanzaId: 'creator-sent-mila-sticker',
            participant: '559691480298@lid',
            quotedMessage: { stickerMessage: { fileSha256: stickerHash } },
          },
        },
      },
    }],
  });

  assert.equal(contexts.length, 1);
  assert.equal(contexts[0].metadata.isReplyToBot, true);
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

function mentionMessage(mentionedJid, participant) {
  return {
    key: { remoteJid: '120363000000000000@g.us', participant: '5511999999999@s.whatsapp.net', id: 'msg-mention', fromMe: false },
    message: {
      extendedTextMessage: {
        text: 'oi',
        contextInfo: { mentionedJid, participant },
      },
    },
  };
}

test('calls fallback for ordinary private messages without a bot mention', async () => {
  const fallbackCalls = [];
  const { handler } = handlerSetup({
    onFallbackMessage: async (ctx) => { fallbackCalls.push(ctx.texto); },
  });

  await handler({
    type: 'notify',
    messages: [{
      key: { remoteJid: '5511999999999@s.whatsapp.net', id: 'msg-private', fromMe: false },
      message: { conversation: 'Oi Mila, tudo bem?' },
    }],
  });
  await tick();

  assert.deepEqual(fallbackCalls, ['Oi Mila, tudo bem?']);
});

test('calls fallback when mentionedJid contains an exact botJid', async () => {
  const botJid = '5511777777777@s.whatsapp.net';
  const { handler, fallbackCalls } = handlerSetup({
    botJids: [botJid],
    onFallbackMessage: async (ctx) => { fallbackCalls.push(ctx.texto); },
  });

  await handler({ type: 'notify', messages: [mentionMessage([botJid], null)] });
  await tick();

  assert.deepEqual(fallbackCalls, ['oi']);
});

test('keeps group chat context separate from the per-sender cooldown key', async () => {
  const botJid = '5511777777777@s.whatsapp.net';
  const contexts = [];
  const { handler } = handlerSetup({
    botJids: [botJid],
    onFallbackMessage: async ctx => { contexts.push(ctx); },
  });
  const message = mentionMessage([botJid], null);
  message.key.participantAlt = '5511888888888:12@s.whatsapp.net';

  await handler({ type: 'notify', messages: [message] });
  await tick();

  assert.equal(contexts[0].remetente, '120363000000000000@g.us');
  assert.equal(contexts[0].rateLimitKey, '5511888888888@s.whatsapp.net');
});

test('gives the persona context when the bot is mentioned without accompanying text', async () => {
  const botJid = '5511777777777@s.whatsapp.net';
  const fallbackCalls = [];
  const { handler } = handlerSetup({
    botJids: [botJid],
    onFallbackMessage: async (ctx) => { fallbackCalls.push(ctx.texto); },
  });

  const message = mentionMessage([botJid], null);
  message.message.extendedTextMessage.text = '@5511777777777';
  await handler({ type: 'notify', messages: [message] });
  await tick();

  assert.deepEqual(fallbackCalls, ['Você foi mencionada diretamente no grupo.']);
});

test('calls fallback when mentionedJid has device suffix matching botJid', async () => {
  const botJid = '5511777777777@s.whatsapp.net';
  const { handler, fallbackCalls } = handlerSetup({
    botJids: [botJid],
    onFallbackMessage: async (ctx) => { fallbackCalls.push(ctx.texto); },
  });

  await handler({ type: 'notify', messages: [mentionMessage([`${botJid.replace('@s.whatsapp.net', ':34@s.whatsapp.net')}`], null)] });
  await tick();

  assert.deepEqual(fallbackCalls, ['oi']);
});

test('matches a Brazilian bot mention when WhatsApp sends its legacy number without the ninth digit', async () => {
  const botJid = '5541985036672@s.whatsapp.net';
  const { handler, fallbackCalls } = handlerSetup({
    botJids: [botJid],
    onFallbackMessage: async ctx => fallbackCalls.push(ctx.texto),
  });

  const message = mentionMessage(['554185036672@s.whatsapp.net'], null);
  message.message.extendedTextMessage.text = '@554185036672 bom dia amor';
  await handler({
    type: 'notify',
    messages: [message],
  });
  await tick();

  assert.deepEqual(fallbackCalls, ['bom dia amor']);
});

test('calls fallback when replying to the bot via contextInfo.participant', async () => {
  const botJid = '5511777777777@s.whatsapp.net';
  const { handler, fallbackCalls } = handlerSetup({
    botJids: [botJid],
    onFallbackMessage: async (ctx) => { fallbackCalls.push(ctx.texto); },
  });

  await handler({ type: 'notify', messages: [mentionMessage(null, botJid)] });
  await tick();

  assert.deepEqual(fallbackCalls, ['oi']);
});

test('calls fallback for a clear Mila search request when WhatsApp omits reply metadata', async () => {
  const fallbackCalls = [];
  const { handler } = handlerSetup({
    onFallbackMessage: async ctx => fallbackCalls.push(ctx.texto),
  });
  await handler({
    type: 'notify',
    messages: [{
      key: { remoteJid: '120363000000000000@g.us', participant: '5511999999999@s.whatsapp.net', id: 'msg-search', fromMe: false },
      message: { extendedTextMessage: { text: 'Oxi, chama o Groq pra pesquisar Mila' } },
    }],
  });
  await tick();
  assert.deepEqual(fallbackCalls, ['Oxi, chama o Groq pra pesquisar Mila']);
});

test('includes quoted bot text in metadata for contextual replies', async () => {
  const botJid = '5511777777777@s.whatsapp.net';
  const contexts = [];
  const { handler } = handlerSetup({
    botJids: [botJid],
    onFallbackMessage: async ctx => contexts.push(ctx),
  });
  const message = mentionMessage(null, botJid);
  message.message.extendedTextMessage.text = 'que trabalho?';
  message.message.extendedTextMessage.contextInfo.quotedMessage = {
    conversation: 'Hoje vence a Somativa 2 de Fundamentos de Programação Web às 23h59.',
  };

  await handler({ type: 'notify', messages: [message] });
  await tick();

  assert.equal(contexts[0].texto, 'que trabalho?');
  assert.match(contexts[0].metadata.quotedText, /Somativa 2/);
});

test('attaches a small recent group conversation window when Mila is called', async () => {
  const botJid = '5511777777777@s.whatsapp.net';
  const contexts = [];
  const { handler } = handlerSetup({ botJids: [botJid], onFallbackMessage: async ctx => contexts.push(ctx) });

  await handler({ type: 'notify', messages: [{
    key: { remoteJid: '120363000000000000@g.us', participant: '5511999999999@s.whatsapp.net', id: 'msg-before', fromMe: false },
    pushName: 'Anny',
    message: { conversation: 'A entrega do trabalho é amanhã às 23h59' },
  }] });
  const call = mentionMessage([botJid], null);
  call.key.id = 'msg-after';
  call.pushName = 'David';
  call.message.extendedTextMessage.text = '@5511777777777 qual trabalho?';
  await handler({ type: 'notify', messages: [call] });

  assert.deepEqual(contexts[0].metadata.recentConversation, [{
    senderName: 'Anny', senderJid: '5511999999999@s.whatsapp.net', text: 'A entrega do trabalho é amanhã às 23h59',
  }]);
});

test('creator mute filter suppresses commands and persona routing for that sender', async () => {
  const ignored = [];
  let globallyPaused = false;
  const { handler, calls, fallbackCalls } = handlerSetup({
    shouldIgnoreSender: async jid => {
      ignored.push(jid);
      return globallyPaused || jid === '5511999999999@s.whatsapp.net';
    },
    onFallbackMessage: async ctx => fallbackCalls.push(ctx.texto),
  });
  await handler({ type: 'notify', messages: [{
    key: { remoteJid: 'group@g.us', participant: '5511999999999@s.whatsapp.net', id: 'muted-command', fromMe: false },
    message: { conversation: '!fig' },
  }] });
  await tick();

  assert.deepEqual(ignored, ['5511999999999@s.whatsapp.net']);
  assert.deepEqual(calls, []);
  assert.deepEqual(fallbackCalls, []);

  globallyPaused = true;
  await handler({ type: 'notify', messages: [{
    key: { remoteJid: 'group@g.us', participant: '5511888888888@s.whatsapp.net', id: 'paused-command', fromMe: false },
    message: { conversation: '!fig' },
  }] });
  await tick();
  assert.deepEqual(calls, []);
});

test('does not call fallback when mentioning someone who is not the bot', async () => {
  const botJid = '5511777777777@s.whatsapp.net';
  const { handler, fallbackCalls } = handlerSetup({
    botJids: [botJid],
    onFallbackMessage: async (ctx) => { fallbackCalls.push(ctx.texto); },
  });

  await handler({ type: 'notify', messages: [mentionMessage(['5511888888888@s.whatsapp.net'], null)] });
  await tick();

  assert.deepEqual(fallbackCalls, []);
});

test('does not call fallback when replying to someone who is not the bot', async () => {
  const botJid = '5511777777777@s.whatsapp.net';
  const { handler, fallbackCalls } = handlerSetup({
    botJids: [botJid],
    onFallbackMessage: async (ctx) => { fallbackCalls.push(ctx.texto); },
  });

  await handler({ type: 'notify', messages: [mentionMessage(null, '5511888888888@s.whatsapp.net')] });
  await tick();

  assert.deepEqual(fallbackCalls, []);
});

test('does not call fallback when message has no mention or reply to the bot', async () => {
  const botJid = '5511777777777@s.whatsapp.net';
  const { handler, fallbackCalls } = handlerSetup({
    botJids: [botJid],
    onFallbackMessage: async (ctx) => { fallbackCalls.push(ctx.texto); },
  });

  await handler({ type: 'notify', messages: [mentionMessage([], null)] });
  await tick();

  assert.deepEqual(fallbackCalls, []);
});

test('does not call fallback when botJids is empty', async () => {
  const { handler, fallbackCalls } = handlerSetup({
    botJids: [],
    onFallbackMessage: async (ctx) => { fallbackCalls.push(ctx.texto); },
  });

  await handler({ type: 'notify', messages: [mentionMessage(['5511777777777@s.whatsapp.net'], null)] });
  await tick();

  assert.deepEqual(fallbackCalls, []);
});
