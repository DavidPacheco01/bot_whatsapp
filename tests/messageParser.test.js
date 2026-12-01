import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as parser from '../src/utils/messageParser.js';

test('unwrapMessage unwraps ephemeral and nested viewOnce content', () => {
  const inner = { imageMessage: { caption: '!fig' } };
  const wrapped = { ephemeralMessage: { message: { viewOnceMessageV2: { message: inner } } } };
  assert.equal(parser.unwrapMessage(wrapped), inner);
  assert.equal(parser.obterTexto(wrapped), '!fig');
  assert.equal(parser.obterMediaDireta(wrapped), inner);
});

test('obterTexto reads conversation, extended text and media captions', () => {
  assert.equal(parser.obterTexto({ conversation: ' hello ' }), 'hello');
  assert.equal(parser.obterTexto({ extendedTextMessage: { text: '!fig' } }), '!fig');
  assert.equal(parser.obterTexto({ imageMessage: { caption: '!s' } }), '!s');
  assert.equal(parser.obterTexto({ videoMessage: { caption: '!sticker' } }), '!sticker');
  assert.equal(parser.obterTexto({ documentMessage: { caption: 'document' } }), 'document');
  assert.equal(parser.obterTexto(null), '');
});

test('normalizarTexto removes one or many numeric and lid mentions', () => {
  assert.equal(parser.normalizarTexto('@279594586349745 !fig'), '!fig');
  assert.equal(parser.normalizarTexto('@123456789@lid !fig'), '!fig');
  assert.equal(parser.normalizarTexto('@Bot1 @Bot2\n!fig arg'), '!fig arg');
  assert.equal(parser.normalizarTexto('@16429088776420'), '');
  assert.equal(parser.normalizarTexto('!fig @123'), '!fig @123');
  assert.equal(parser.normalizarTexto(null), '');
});

test('extrairComando normalizes trigger and preserves args', () => {
  assert.deepEqual(parser.extrairComando('!FIG one two'), { gatilho: 'fig', args: ['one', 'two'] });
  assert.equal(parser.extrairComando('hello !fig'), null);
  assert.equal(parser.extrairComando('!'), null);
});

test('obterQuoted unwraps quoted ephemeral media', () => {
  const image = { imageMessage: { mimetype: 'image/jpeg' } };
  const message = {
    extendedTextMessage: {
      contextInfo: { quotedMessage: { ephemeralMessage: { message: image } } },
    },
  };
  assert.equal(parser.obterQuoted(message), image);
  assert.equal(parser.temMediaValida(parser.obterQuoted(message)), true);
});

test('montarQuotedKey uses stanzaId and quoted lid participant in groups', () => {
  const message = {
    key: { remoteJid: '123@g.us', id: 'command', participant: '999@lid' },
    message: {
      extendedTextMessage: {
        contextInfo: { stanzaId: 'quoted-id', participant: '456@lid' },
      },
    },
  };
  assert.deepEqual(parser.montarQuotedKey(message, message.key), {
    remoteJid: '123@g.us', id: 'quoted-id', participant: '456@lid',
  });
});

test('montarQuotedKey falls back to original participant', () => {
  const key = { remoteJid: '123@g.us', id: 'id', participant: '999@lid' };
  assert.deepEqual(parser.montarQuotedKey({ message: { imageMessage: {} } }, key), key);
});

test('extrairAlbumId supports direct and wrapped messageContextInfo', () => {
  const association = { messageAssociation: { parentMessageKey: { id: 'album-1' } } };
  assert.equal(parser.extrairAlbumId({ message: { messageContextInfo: association } }), 'album-1');
  assert.equal(parser.extrairAlbumId({
    message: { ephemeralMessage: { message: { messageContextInfo: association } } },
  }), 'album-1');
  assert.equal(parser.extrairAlbumId({ message: { imageMessage: {} } }), null);
});

test('metadata handles groups, lid senders, mentions and replies to bot', () => {
  const message = {
    key: { remoteJid: 'group@g.us', participant: 'sender@lid' },
    botJid: 'bot@lid',
    message: {
      extendedTextMessage: {
        text: '@123 hello',
        contextInfo: { mentionedJid: ['bot@lid'], participant: 'bot@lid' },
      },
    },
  };
  assert.deepEqual(parser.extrairMetadados(message), {
    textoLimpo: 'hello', isGroup: true, isMentionedBot: true,
    isReplyToBot: true, senderJid: 'sender@lid',
  });
});

test('metadata uses the alternate phone JID for creator identity when available', () => {
  const message = {
    key: {
      remoteJid: 'group@g.us',
      participant: '12345@lid',
      participantAlt: '5596991480298@s.whatsapp.net',
      remoteJidAlt: 'group-alt@g.us',
    },
    message: { conversation: 'Mila, oi' },
  };
  assert.equal(parser.extrairMetadados(message).senderJid, '5596991480298@s.whatsapp.net');
});

test('system, status and old-message filters are pure', () => {
  assert.equal(parser.ehMensagemSistema({ message: { protocolMessage: {} } }), true);
  assert.equal(parser.ehMensagemSistema({ message: { senderKeyDistributionMessage: {} } }), true);
  assert.equal(parser.ehMensagemStub({ key: {} }), true);
  assert.equal(parser.ehStatusBroadcast({ remoteJid: 'status@broadcast' }), true);
  assert.equal(parser.mensagemEhAntiga({ messageTimestamp: 100 }, 101_000), false);
  assert.equal(parser.mensagemEhAntiga({ messageTimestamp: 100 }, 401_001), true);
  assert.equal(parser.ehMensagemPropria({ fromMe: true }), true);
});
