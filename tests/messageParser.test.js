/**
 * tests/messageParser.test.js
 * Testes unitários para src/utils/messageParser.js usando node:test e node:assert.
 */

import { test } from 'node:test';
import assert from 'node:assert';
import * as parser from '../src/utils/messageParser.js';

test('obterTexto extrai conversation', () => {
  const msg = { conversation: 'ola mundo' };
  assert.strictEqual(parser.obterTexto(msg), 'ola mundo');
});

test('obterTexto extrai extendedTextMessage.text', () => {
  const msg = { extendedTextMessage: { text: 'texto estendido' } };
  assert.strictEqual(parser.obterTexto(msg), 'texto estendido');
});

test('obterTexto extrai imageMessage.caption', () => {
  const msg = { imageMessage: { caption: '!fig' } };
  assert.strictEqual(parser.obterTexto(msg), '!fig');
});

test('obterTexto extrai videoMessage.caption', () => {
  const msg = { videoMessage: { caption: '!figurinha' } };
  assert.strictEqual(parser.obterTexto(msg), '!figurinha');
});

test('obterTexto retorna string vazia para mensagem indefinida', () => {
  assert.strictEqual(parser.obterTexto(undefined), '');
  assert.strictEqual(parser.obterTexto(null), '');
});

test('normalizarTexto remove menção inicial @numero', () => {
  assert.strictEqual(
    parser.normalizarTexto('@279594586349745 !fig'),
    '!fig'
  );
});

test('normalizarTexto remove menção com DDI', () => {
  assert.strictEqual(
    parser.normalizarTexto('@5541999999999 !figurinha arg1'),
    '!figurinha arg1'
  );
});

test('normalizarTexto não altera texto sem menção', () => {
  assert.strictEqual(parser.normalizarTexto('!fig'), '!fig');
});

test('normalizarTexto retorna vazio para entrada indefinida', () => {
  assert.strictEqual(parser.normalizarTexto(undefined), '');
  assert.strictEqual(parser.normalizarTexto(null), '');
});

test('obterMediaDireta retorna mensagem com imageMessage', () => {
  const msg = { imageMessage: { caption: '!fig' } };
  assert.strictEqual(parser.obterMediaDireta(msg), msg);
});

test('obterMediaDireta retorna mensagem com videoMessage', () => {
  const msg = { videoMessage: { caption: '!fig' } };
  assert.strictEqual(parser.obterMediaDireta(msg), msg);
});

test('obterMediaDireta retorna null para mensagem sem mídia', () => {
  const msg = { conversation: 'apenas texto' };
  assert.strictEqual(parser.obterMediaDireta(msg), null);
});

test('obterQuoted retorna quotedMessage de extendedTextMessage', () => {
  const quoted = { imageMessage: { caption: '!fig' } };
  const msg = {
    extendedTextMessage: { contextInfo: { quotedMessage: quoted } },
  };
  assert.strictEqual(parser.obterQuoted(msg), quoted);
});

test('obterQuoted retorna quotedMessage de contextInfo direto', () => {
  const quoted = { videoMessage: {} };
  const msg = { contextInfo: { quotedMessage: quoted } };
  assert.strictEqual(parser.obterQuoted(msg), quoted);
});

test('obterQuoted retorna null quando não há quote', () => {
  const msg = { conversation: 'sem quote' };
  assert.strictEqual(parser.obterQuoted(msg), null);
});

test('temMediaValida retorna true para imagem', () => {
  assert.strictEqual(parser.temMediaValida({ imageMessage: {} }), true);
});

test('temMediaValida retorna true para vídeo', () => {
  assert.strictEqual(parser.temMediaValida({ videoMessage: {} }), true);
});

test('temMediaValida retorna true para GIF', () => {
  assert.strictEqual(parser.temMediaValida({ gifMessage: {} }), true);
});

test('temMediaValida retorna false para texto puro', () => {
  assert.strictEqual(parser.temMediaValida({ conversation: 'oi' }), false);
});

test('extrairAlbumId extrai parentMessageKey.id', () => {
  const msg = {
    message: {
      messageContextInfo: {
        messageAssociation: { parentMessageKey: { id: 'album-123' } },
      },
    },
  };
  assert.strictEqual(parser.extrairAlbumId(msg), 'album-123');
});

test('extrairAlbumId retorna null quando não há album', () => {
  const msg = { message: { imageMessage: {} } };
  assert.strictEqual(parser.extrairAlbumId(msg), null);
});

test('montarQuotedKey inclui remoteJid e participant', () => {
  const chave = { remoteJid: '12345@s.whatsapp.net', id: 'msg-1', participant: '12345@s.whatsapp.net' };
  const mensagem = {
    message: {
      imageMessage: {
        contextInfo: { stanzaId: 'stanza-1', participant: '12345@s.whatsapp.net' },
      },
    },
  };
  const key = parser.montarQuotedKey(mensagem, chave);
  assert.strictEqual(key.remoteJid, '12345@s.whatsapp.net');
  assert.strictEqual(key.id, 'stanza-1');
  assert.strictEqual(key.participant, '12345@s.whatsapp.net');
});

test('montarQuotedKey usa chave.id quando contextInfo não tem stanzaId', () => {
  const chave = { remoteJid: '12345@s.whatsapp.net', id: 'msg-1', participant: '12345@s.whatsapp.net' };
  const mensagem = { message: { imageMessage: {} } };
  const key = parser.montarQuotedKey(mensagem, chave);
  assert.strictEqual(key.id, 'msg-1');
});

test('extrairComando extrai gatilho e args', () => {
  const resultado = parser.extrairComando('!fig arg1 arg2');
  assert.strictEqual(resultado.gatilho, 'fig');
  assert.deepStrictEqual(resultado.args, ['arg1', 'arg2']);
});

test('extrairComando retorna null para texto sem exclamação', () => {
  assert.strictEqual(parser.extrairComando('apenas texto'), null);
});

test('extrairComando converte gatilho para minúsculo', () => {
  const resultado = parser.extrairComando('!FIG');
  assert.strictEqual(resultado.gatilho, 'fig');
});

test('ehMensagemSistema detecta protocolMessage', () => {
  const msg = { message: { protocolMessage: {} } };
  assert.strictEqual(parser.ehMensagemSistema(msg), true);
});

test('ehMensagemSistema detecta senderKeyDistributionMessage', () => {
  const msg = { message: { senderKeyDistributionMessage: {} } };
  assert.strictEqual(parser.ehMensagemSistema(msg), true);
});

test('ehMensagemSistema retorna false para mensagem normal', () => {
  const msg = { message: { conversation: 'oi' } };
  assert.strictEqual(parser.ehMensagemSistema(msg), false);
});

test('ehMensagemStub retorna true quando não há mensagem.message', () => {
  assert.strictEqual(parser.ehMensagemStub({ key: {} }), true);
  assert.strictEqual(parser.ehMensagemStub(null), true);
});

test('ehMensagemStub retorna false quando há mensagem.message', () => {
  assert.strictEqual(parser.ehMensagemStub({ message: { conversation: 'oi' } }), false);
});

test('ehStatusBroadcast detecta status@broadcast', () => {
  assert.strictEqual(parser.ehStatusBroadcast({ remoteJid: 'status@broadcast' }), true);
  assert.strictEqual(parser.ehStatusBroadcast({ remoteJid: '123@s.whatsapp.net' }), false);
});

test('ehMensagemPropria detecta fromMe true', () => {
  assert.strictEqual(parser.ehMensagemPropria({ fromMe: true }), true);
  assert.strictEqual(parser.ehMensagemPropria({ fromMe: false }), false);
});
