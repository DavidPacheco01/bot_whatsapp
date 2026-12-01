import { downloadMediaMessage } from '@whiskeysockets/baileys';
import { readdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { taskQueue } from '../services/taskQueue.js';
import * as parser from '../utils/messageParser.js';
import { setLastUpsert } from '../state/lastUpsert.js';
import { createSoundStickerMessage } from '../whatsapp/soundSticker.js';
import { isMilaStickerMessage } from '../services/personaStickers.js';

const SENT_ID_TTL_MS = 60000;
const ALBUM_TTL_MS = 30000;
const ALBUM_DEBOUNCE_MS = 1200;
const MAX_ALBUM_CACHE = 30;
const RATE_LIMIT_WINDOW_MS = 60 * 1000;
const RATE_LIMIT_MAX = 30;
const MAX_RECENT_GROUPS = 25;
const MAX_RECENT_GROUP_MESSAGES = 12;
const PROCESSED_MESSAGE_TTL_MS = 5 * 60 * 1000;
const PROCESSED_MESSAGE_MAX = 1000;

const noopFallbackMessageHandler = async () => {};
let registeredFallbackMessageHandler = noopFallbackMessageHandler;

export function setFallbackMessageHandler(handler) {
  if (typeof handler !== 'function') throw new TypeError('Fallback message handler must be a function');
  registeredFallbackMessageHandler = handler;
}

const MESSAGE_WRAPPERS = [
  'deviceSentMessage',
  'ephemeralMessage',
  'viewOnceMessage',
  'viewOnceMessageV2',
];

function isExplicitMilaRequest(text) {
  if (typeof text !== 'string') return false;
  return /\bmila(?:\s+bot)?\b/i.test(text) &&
    /\b(?:pesquise|pesquisar|pesquisa|procure|procurar|busque|buscar|busca|investigue|investigar)\b/i.test(text);
}

function jidComparisonForms(jid) {
  const normalized = parser.normalizeJid(jid);
  const forms = new Set(normalized ? [normalized] : []);
  if (!normalized.endsWith('@s.whatsapp.net')) return forms;
  const digits = normalized.slice(0, -'@s.whatsapp.net'.length).replace(/\D/g, '');
  if (!digits.startsWith('55')) return forms;
  if (digits.length === 12) forms.add(`${digits.slice(0, 4)}9${digits.slice(4)}@s.whatsapp.net`);
  if (digits.length === 13 && digits[4] === '9') forms.add(`${digits.slice(0, 4)}${digits.slice(5)}@s.whatsapp.net`);
  return forms;
}

function sameJid(left, right) {
  const leftForms = jidComparisonForms(left);
  return [...jidComparisonForms(right)].some(form => leftForms.has(form));
}

export function unwrapMessage(message) {
  let current = message?.message;
  const visited = new Set();
  while (current && typeof current === 'object' && !visited.has(current)) {
    visited.add(current);
    const wrapper = MESSAGE_WRAPPERS.find(key => current[key]?.message);
    if (!wrapper) break;
    current = current[wrapper].message;
  }
  return current || null;
}

export async function carregarComandos(commandsDir) {
  const commands = new Map();
  let files;
  try {
    files = await readdir(commandsDir);
  } catch (error) {
    if (error.code === 'ENOENT') {
      console.error(`[commands] Directory ${commandsDir} not found; starting with no commands`);
      return commands;
    }
    throw error;
  }
  const commandFiles = files.filter(file => file.endsWith('.js')).sort();

  for (const file of commandFiles) {
    try {
      const module = await import(pathToFileURL(resolve(commandsDir, file)).href);
      if (typeof module.run !== 'function' || !module.nome) continue;
      const names = new Set([module.nome, file.slice(0, -3), ...(module.aliases || [])]);
      for (const name of names) commands.set(`!${name.toLowerCase()}`, module);
    } catch (error) {
      console.error(`[commands] Failed to load ${file}: ${error.message}`);
    }
  }
  console.log(`[commands] Loaded ${new Set(commands.values()).size} command module(s)`);
  return commands;
}

function createSentMessageIds() {
  const ids = new Set();
  const timers = new Map();
  return {
    add(id) {
      if (!id || ids.has(id)) return;
      ids.add(id);
      const timer = setTimeout(() => {
        ids.delete(id);
        timers.delete(id);
      }, SENT_ID_TTL_MS);
      timer.unref();
      timers.set(id, timer);
    },
    has: id => ids.has(id),
    clear() {
      for (const timer of timers.values()) clearTimeout(timer);
      ids.clear();
      timers.clear();
    },
  };
}

export function criarMessageHandler({
  sock,
  comandos,
  fila = taskQueue,
  onFallbackMessage = null,
  maxLote = 15,
  botJids = [],
  messageCache,
  shouldIgnoreSender = async () => false,
}) {
  const sentMessageIds = createSentMessageIds();
  const recentBotMessageIds = new Set();
  const pendingStickerAcks = new Set();
  const albums = new Map();
  const rateLimits = new Map();
  const recentGroupMessages = new Map();
  const processedMessages = new Map();

  function rememberBotMessageId(remoteJid, id) {
    if (!id) return;
    const key = `${remoteJid}:${id}`;
    recentBotMessageIds.delete(key);
    recentBotMessageIds.add(key);
    if (recentBotMessageIds.size > 500) {
      recentBotMessageIds.delete(recentBotMessageIds.values().next().value);
    }
  }

  sock.ev.on('messages.update', updates => {
    for (const { key, update } of updates || []) {
      if (!key?.fromMe || !pendingStickerAcks.has(key.id)) continue;
      console.log(`[sticker] delivery status=${update?.status ?? 'unknown'} remoteJid=${key.remoteJid}`);
      if (Number(update?.status) >= 3) pendingStickerAcks.delete(key.id);
    }
  });

  function isRateLimited(remoteJid) {
    const now = Date.now();
    const entry = rateLimits.get(remoteJid);
    if (!entry) {
      rateLimits.set(remoteJid, { count: 1, resetAt: now + RATE_LIMIT_WINDOW_MS });
      return false;
    }
    if (now > entry.resetAt) {
      entry.count = 1;
      entry.resetAt = now + RATE_LIMIT_WINDOW_MS;
      return false;
    }
    entry.count += 1;
    return entry.count > RATE_LIMIT_MAX;
  }

  function send(remoteJid, content, quoted, options = {}) {
    const startedAt = Date.now();
    return sock.sendMessage(remoteJid, content, { ...options, quoted }).then(result => {
      const durationMs = Date.now() - startedAt;
      sentMessageIds.add(result?.key?.id);
      rememberBotMessageId(remoteJid, result?.key?.id);
      if (typeof content?.text === 'string' && durationMs >= 1000) {
        console.warn(`[send] WhatsApp text send was slow durationMs=${durationMs}`);
      }
      if (messageCache && result?.key?.id) {
        messageCache.set({ remoteJid, id: result.key.id }, content);
      }
      if (content?.sticker && result?.key?.id) {
        pendingStickerAcks.add(result.key.id);
        setTimeout(() => pendingStickerAcks.delete(result.key.id), 10 * 60 * 1000).unref();
        console.log(`[sticker] relay accepted remoteJid=${remoteJid} status=${result.status ?? 'unknown'}`);
      }
      return result;
    });
  }

  async function sendSoundSticker(remoteJid, sticker, audio, seconds, quoted) {
    const outgoing = await createSoundStickerMessage(sock, remoteJid, sticker, audio, seconds, quoted);
    sentMessageIds.add(outgoing.key.id);
    rememberBotMessageId(remoteJid, outgoing.key.id);
    if (messageCache) messageCache.set({ remoteJid, id: outgoing.key.id }, outgoing.message);
    pendingStickerAcks.add(outgoing.key.id);
    setTimeout(() => pendingStickerAcks.delete(outgoing.key.id), 10 * 60 * 1000).unref();
    await sock.relayMessage(remoteJid, outgoing.message, { messageId: outgoing.key.id });
    console.log(`[sticker] sound sticker relay accepted remoteJid=${remoteJid} id=${outgoing.key.id}`);
    return outgoing;
  }

  function targetFor(message, quoted = null, content = null) {
    const msgContent = content !== null && content !== undefined ? content : message.message;
    return quoted
      ? { key: parser.montarQuotedKey(message, message.key), message: quoted }
      : { key: message.key, message: msgContent };
  }

  async function downloadBounded(target, maxBytes) {
    const stream = await downloadMediaMessage(target, 'stream');
    const chunks = [];
    let total = 0;
    for await (const chunk of stream) {
      total += chunk.length;
      if (total > maxBytes) {
        stream.destroy();
        const error = new Error('Media exceeds the configured download limit');
        error.code = 'MEDIA_TOO_LARGE';
        throw error;
      }
      chunks.push(chunk);
    }
    return Buffer.concat(chunks, total);
  }

  function createContext(message, commandInfo, target, metadata) {
    return {
      sock,
      remetente: message.key.remoteJid,
      rateLimitKey: parser.normalizeJid(
        message.key.participantAlt || metadata.senderJid || message.key.remoteJidAlt || message.key.remoteJid,
      ),
      mensagem: message,
      chave: message.key,
      args: commandInfo?.args || [],
      texto: metadata.textoLimpo,
      comando: commandInfo?.gatilho || null,
      media: parser.obterMediaDireta(target.message),
      metadata,
      downloadMedia: maxBytes => downloadBounded(target, maxBytes),
      reply: (content, options = {}) => send(message.key.remoteJid, content, message, options),
      replySoundSticker: (sticker, audio, seconds) => sendSoundSticker(
        message.key.remoteJid,
        sticker,
        audio,
        seconds,
        message,
      ),
    };
  }

  async function executeCommand(message, commandInfo, target, metadata) {
    const module = comandos.get(`!${commandInfo.gatilho}`);
    if (!module) return;
    console.log(`[command] !${commandInfo.gatilho} executed`);
    try {
      await module.run(createContext(message, commandInfo, target, metadata));
    } catch (error) {
      console.error(`[command] !${commandInfo.gatilho} failed: ${error.message}`);
      try {
        await send(message.key.remoteJid, {
          text: 'Não consegui processar o comando. Tente novamente com outra mídia.',
        }, message);
      } catch (replyError) {
        console.error(`[command] Failed to send error reply: ${replyError.message}`);
      }
    }
  }

  function cleanAlbums() {
    const now = Date.now();
    for (const [id, album] of albums) {
      if (now - album.updatedAt <= ALBUM_TTL_MS) continue;
      clearTimeout(album.timer);
      albums.delete(id);
    }
  }

  function addToAlbum(albumId, message) {
    cleanAlbums();
    const album = albums.get(albumId) || {
      messages: [],
      ids: new Set(),
      processedIds: new Set(),
      active: false,
      sentCount: 0,
      updatedAt: Date.now(),
      timer: null,
      commandInfo: null,
      requestMessage: null,
      requestMetadata: null,
    };
    if (!album.ids.has(message.key.id) && album.messages.length < MAX_ALBUM_CACHE) {
      album.ids.add(message.key.id);
      album.messages.push(message);
    }
    album.updatedAt = Date.now();
    albums.set(albumId, album);
    return album;
  }

  function flushAlbum(albumId) {
    const album = albums.get(albumId);
    if (!album?.active) return;
    album.timer = null;
    const pending = album.messages.filter(message => !album.processedIds.has(message.key.id));
    const available = Math.max(0, maxLote - album.sentCount);
    const batch = pending.slice(0, available);

    if (!batch.length) {
      if (!album.messages.length && album.requestMessage) {
        void send(album.requestMessage.key.remoteJid, {
          text: 'Não encontrei esse álbum no cache. Reenvie as mídias com a legenda !fig.',
        }, album.requestMessage).catch(error => {
          console.error(`[album] Failed to send cache warning: ${error.message}`);
        });
      }
      return;
    }

    const tasks = batch.map(message => {
      album.processedIds.add(message.key.id);
      return () => executeCommand(message, album.commandInfo, targetFor(message), {
        ...album.requestMetadata,
        textoLimpo: album.commandInfo ? `!${album.commandInfo.gatilho}` : '',
        senderJid: message.key.participant || message.key.remoteJid,
      });
    });
    album.sentCount += batch.length;
    album.updatedAt = Date.now();
    void fila.enqueueBatch(tasks).catch(error => {
      console.error(`[album] Batch failed: ${error.message}`);
    });
  }

  function scheduleAlbum(albumId, album) {
    clearTimeout(album.timer);
    album.timer = setTimeout(() => {
      try {
        flushAlbum(albumId);
      } catch (error) {
        console.error(`[album] Failed to schedule batch: ${error.message}`);
      }
    }, ALBUM_DEBOUNCE_MS);
    album.timer.unref();
  }

  function normalizeJid(jid) {
    if (!jid) return '';
    // Baileys v7 pode entregar remoteJid no formato @lid; normaliza para @s.whatsapp.net
    // quando houver participantAlt / remoteJidAlt disponíveis. A comparação de autorização
    // funciona contra o número base (sem sufixo de servidor).
    const userPart = jid.replace(/@.*$/, '');
    return userPart;
  }

  async function processMessage(message, content) {
    if (!message?.key || parser.ehMensagemSistema(message)) return;
    if (parser.ehStatusBroadcast(message.key)) return;
    if (parser.mensagemEhAntiga(message)) return;

    // Atualiza o cache com a mensagem normalizada pelo Baileys, sem reprocessar
    // o eco das mensagens enviadas pelo bot.
    if (message.key.fromMe && sentMessageIds.has(message.key.id)) {
      if (messageCache && message.key.id && content) {
        messageCache.set({ remoteJid: message.key.remoteJid, id: message.key.id }, content);
      }
      return;
    }

    const remoteJid = message.key.remoteJid || '';
    const remoteJidAlt = message.key.remoteJidAlt || '';
    const participantAlt = message.key.participantAlt || '';
    // Se for @lid, usar o Alt (número real). Caso contrário, usa o remoteJid.
    const targetJid = remoteJid.endsWith('@lid') && remoteJidAlt ? remoteJidAlt : remoteJid;
    const jidUser = normalizeJid(targetJid || participantAlt);

    // Log limpo (sem conteúdo sensível) para mensagens com prefixo !
    const textoLimpo = parser.normalizarTexto(parser.obterTexto(content));
    if (textoLimpo.startsWith('!')) {
      const jidType = remoteJid.includes('@lid') ? '@lid' : remoteJid.includes('@g.us') ? '@g.us' : '@s.whatsapp.net';
      console.log(`[msg] !command remoteJid=${jidType}`);
    }

    // Rate limit aplicado apenas quando há comando ! a ser executado
    if (textoLimpo.startsWith('!') && isRateLimited(jidUser)) {
      console.log(`[msg] discarded: rate limited sender jid=${jidUser}`);
      return;
    }

    if (messageCache && message.key?.id && content) {
      messageCache.set({ remoteJid: message.key.remoteJid, id: message.key.id }, content);
    }

    const baseMetadata = parser.extrairMetadados(message);
    const contextInfo = parser.extrairContextInfo(message);
    const quotedMessage = parser.obterQuoted(content);
    const quotedPersonaSticker = quotedMessage?.stickerMessage
      ? await isMilaStickerMessage(quotedMessage)
      : false;
    const metadata = {
      ...baseMetadata,
      senderName: typeof message.pushName === 'string' ? message.pushName.slice(0, 50) : '',
      quotedText: quotedMessage ? parser.normalizarTexto(parser.obterTexto(quotedMessage)) : '',
      quotedSenderJid: contextInfo.participant && !botJids.some(jid => sameJid(jid, contextInfo.participantAlt || contextInfo.participant))
        ? parser.normalizeJid(contextInfo.participantAlt || contextInfo.participant)
        : '',
      targetMentions: (contextInfo.mentionedJid || [])
        .filter(jid => !botJids.some(botJid => sameJid(botJid, jid)))
        .map(parser.normalizeJid),
      isMentionedBot: baseMetadata.isMentionedBot ||
        contextInfo.mentionedJid?.some(jid =>
          botJids.some(botJid => sameJid(jid, botJid))
        ) || false,
      isReplyToBot: baseMetadata.isReplyToBot ||
        [contextInfo.participantAlt, contextInfo.participant].some(participant =>
          participant && botJids.some(botJid => sameJid(participant, botJid))
        ) ||
        quotedPersonaSticker ||
        recentBotMessageIds.has(`${remoteJid}:${contextInfo.stanzaId}`),
    };
    if (metadata.isGroup && contextInfo.mentionedJid?.length) {
      console.log(`[msg] group mention count=${contextInfo.mentionedJid.length} matchedMila=${metadata.isMentionedBot}`);
    }
    if (metadata.isGroup) {
      const recent = recentGroupMessages.get(remoteJid) || [];
      metadata.recentConversation = recent.slice(-6);
      const messageText = parser.normalizarTexto(parser.obterTexto(content)).slice(0, 400);
      if (!message.key.fromMe && messageText) {
        recentGroupMessages.delete(remoteJid);
        recent.push({ senderName: metadata.senderName, senderJid: parser.normalizeJid(message.key.participantAlt || message.key.participant || metadata.senderJid), text: messageText });
        recentGroupMessages.set(remoteJid, recent.slice(-MAX_RECENT_GROUP_MESSAGES));
        while (recentGroupMessages.size > MAX_RECENT_GROUPS) {
          recentGroupMessages.delete(recentGroupMessages.keys().next().value);
        }
      }
    }
    const senderIdentity = parser.normalizeJid(
      message.key.participantAlt || metadata.senderJid || message.key.remoteJidAlt || remoteJid,
    );
    if (!message.key.fromMe && await shouldIgnoreSender(senderIdentity)) {
      console.log('[msg] ignored by Mila creator control');
      return;
    }
    const commandInfo = parser.extrairComando(metadata.textoLimpo);
    const directMedia = parser.obterMediaDireta(content);
    const albumId = directMedia && parser.extrairAlbumId(message);

    if (albumId) {
      const album = addToAlbum(albumId, message);
      if (commandInfo && comandos.has(`!${commandInfo.gatilho}`)) {
        album.active = true;
        album.commandInfo = commandInfo;
        album.requestMessage = message;
        album.requestMetadata = metadata;
      }
      if (album.active) scheduleAlbum(albumId, album);
      return;
    }

    if (commandInfo && comandos.has(`!${commandInfo.gatilho}`)) {
      const quoted = parser.obterQuoted(content);
      const contextInfo = parser.extrairContextInfo(message);
      if (quoted?.albumMessage && contextInfo.stanzaId) {
        const album = addToAlbum(contextInfo.stanzaId, message);
        album.messages = album.messages.filter(item => item.key.id !== message.key.id);
        album.ids.delete(message.key.id);
        album.active = true;
        album.commandInfo = commandInfo;
        album.requestMessage = message;
        album.requestMetadata = metadata;
        scheduleAlbum(contextInfo.stanzaId, album);
        return;
      }

      const cachedQuoted = !parser.temMediaValida(quoted) && contextInfo.stanzaId && messageCache
        ? messageCache.get({ remoteJid: message.key.remoteJid, id: contextInfo.stanzaId })
        : null;
      const quotedMedia = parser.temMediaValida(quoted)
        ? quoted
        : parser.temMediaValida(cachedQuoted) ? cachedQuoted : null;
      const mediaTarget = directMedia ? 'direct' : quotedMedia ? 'quoted' : 'none';
      console.log(`[command] !${commandInfo.gatilho} mediaTarget=${mediaTarget}`);
      const target = targetFor(message, directMedia ? null : quotedMedia, content);
      void fila.enqueue(() => executeCommand(message, commandInfo, target, metadata));
      return;
    }

    if (!metadata.isGroup || metadata.isMentionedBot || metadata.isReplyToBot || isExplicitMilaRequest(textoLimpo)) {
      const ctx = createContext(message, null, targetFor(message, null, content), metadata);
      if (!ctx.texto && metadata.isMentionedBot) {
        ctx.texto = 'Você foi mencionada diretamente no grupo.';
      }
      await (onFallbackMessage || registeredFallbackMessageHandler)(ctx);
    }
  }

  async function handler(event) {
    console.log('[upsert:raw]', JSON.stringify({
      type: event.type,
      count: event.messages?.length,
      firstId: event.messages?.[0]?.key?.id,
      fromMe: event.messages?.[0]?.key?.fromMe,
      remoteJid: event.messages?.[0]?.key?.remoteJid,
      alt: event.messages?.[0]?.key?.remoteJidAlt,
      msgKeys: event.messages?.[0]?.message
        ? Object.keys(event.messages[0].message)
        : null,
    }));
    setLastUpsert({
      type: event.type,
      count: event.messages?.length,
      fromMe: event.messages?.[0]?.key?.fromMe,
      remoteJid: event.messages?.[0]?.key?.remoteJid,
      alt: event.messages?.[0]?.key?.remoteJidAlt,
      msgKeys: event.messages?.[0]?.message
        ? Object.keys(event.messages[0].message)
        : null,
    });
    if (event.type !== 'notify' && event.type !== 'append') return;
    for (const message of event.messages || []) {
      const upsertType = event.type;
      const messageId = message?.key?.id && message?.key?.remoteJid
        ? `${message.key.remoteJid}:${message.key.id}:${message.key.fromMe ? 'me' : 'other'}`
        : null;
      if (messageId) {
        const processedAt = processedMessages.get(messageId);
        if (processedAt && Date.now() - processedAt < PROCESSED_MESSAGE_TTL_MS) continue;
        processedMessages.delete(messageId);
      }
      const content = unwrapMessage(message);

      // Ignorar silenciosamente eventos sem conteúdo (recibos/pings de protocolo),
      // registrando o stubType quando for relevante.
      if (!content) {
        const stubType = message?.message?.protocolMessage
          ? 'protocol'
          : message?.message?.senderKeyDistributionMessage
            ? 'senderKeyDistribution'
            : 'empty_or_null';
        if (stubType) {
          console.log(`[upsert] type=${upsertType} fromMe=${message?.key?.fromMe} remoteJid=${message?.key?.remoteJid} alt=${message?.key?.remoteJidAlt || '-'} stubType=${stubType} keys=${message?.message ? Object.keys(message.message).join(',') : null}`);
        }
        continue;
      }

      console.log(`[upsert] type=${upsertType} fromMe=${message?.key?.fromMe} remoteJid=${message?.key?.remoteJid} alt=${message?.key?.remoteJidAlt || '-'} keys=${Object.keys(content).join(',')}`);
      try {
        await processMessage(message, content);
        if (messageId) {
          processedMessages.set(messageId, Date.now());
          while (processedMessages.size > PROCESSED_MESSAGE_MAX) {
            processedMessages.delete(processedMessages.keys().next().value);
          }
        }
      } catch (error) {
        console.error(`[messages] Handler error: ${error.message}`);
      }
    }
  }

  handler.sendTo = async (remoteJid, content) => {
    const messageContent = typeof content === 'string' ? { text: content } : content;
    const result = await send(remoteJid, messageContent, null);
    if (typeof messageContent?.text === 'string') {
      try {
        await registeredFallbackMessageHandler?.rememberAssistantMessage?.(remoteJid, messageContent.text);
      } catch {
        console.warn('[memory] Could not retain proactive assistant message');
      }
    }
    return result;
  };

  handler.close = () => {
    sentMessageIds.clear();
    recentBotMessageIds.clear();
    for (const album of albums.values()) clearTimeout(album.timer);
    albums.clear();
    recentGroupMessages.clear();
  };

  return handler;
}
