import { test } from 'node:test';
import assert from 'node:assert/strict';
import { criarMessageHandler, setFallbackMessageHandler } from '../src/handlers/messageHandler.js';

function makeSock() {
  return {
    ev: { on: () => {} },
    sendMessage: async () => ({ key: { id: 'sent-1' } }),
  };
}

function botMention() {
  return {
    type: 'notify',
    messages: [{
      key: { remoteJid: 'group@g.us', participant: 'sender@s.whatsapp.net', id: 'message-1' },
      message: {
        extendedTextMessage: {
          text: '@bot hello',
          contextInfo: { mentionedJid: ['bot@s.whatsapp.net'] },
        },
      },
    }],
  };
}

function createHandler(options = {}) {
  return criarMessageHandler({
    sock: makeSock(),
    comandos: new Map(),
    botJids: ['bot@s.whatsapp.net'],
    ...options,
  });
}

test('fallback registry defaults to a no-op without any setter call', async () => {
  const handler = createHandler();
  await assert.doesNotReject(() => handler(botMention()));
});

test('second registered fallback handler replaces the first dynamically', async () => {
  const calls = [];
  setFallbackMessageHandler(async () => calls.push('first'));
  const handler = createHandler();
  setFallbackMessageHandler(async () => calls.push('second'));

  await handler(botMention());
  assert.deepEqual(calls, ['second']);
  setFallbackMessageHandler(async () => {});
});

test('explicit fallback parameter still takes precedence over the registry', async () => {
  const calls = [];
  setFallbackMessageHandler(async () => calls.push('registered'));
  const handler = createHandler({ onFallbackMessage: async () => calls.push('explicit') });

  await handler(botMention());
  assert.deepEqual(calls, ['explicit']);
  setFallbackMessageHandler(async () => {});
});
