const MAX_MESSAGE_AGE_SECONDS = 300;
const WRAPPERS = [
  'deviceSentMessage',
  'ephemeralMessage',
  'viewOnceMessage',
  'viewOnceMessageV2',
  'viewOnceMessageV2Extension',
  'documentWithCaptionMessage',
  'editedMessage',
];

export function unwrapMessage(message) {
  let current = message;
  const visited = new Set();
  while (current && typeof current === 'object' && !visited.has(current)) {
    visited.add(current);
    const wrapper = WRAPPERS.find(key => current[key]?.message);
    if (!wrapper) break;
    current = current[wrapper].message;
  }
  return current || null;
}

export function obterTexto(message) {
  const content = unwrapMessage(message);
  if (!content) return '';
  return String(
    content.conversation ||
    content.extendedTextMessage?.text ||
    content.imageMessage?.caption ||
    content.videoMessage?.caption ||
    content.documentMessage?.caption ||
    content.caption ||
    ''
  ).trim();
}

export function normalizarTexto(text) {
  if (!text) return '';
  return String(text).replace(/^(?:@\S+\s*)+/u, '').trim();
}

export function obterMediaDireta(message) {
  const content = unwrapMessage(message);
  return content && (content.imageMessage || content.videoMessage || content.gifMessage)
    ? content
    : null;
}

export function temMediaValida(message) {
  return Boolean(obterMediaDireta(message));
}

export function extrairContextInfo(message) {
  const content = unwrapMessage(message?.message || message);
  if (!content) return {};
  const contexts = [
    content.extendedTextMessage?.contextInfo,
    content.imageMessage?.contextInfo,
    content.videoMessage?.contextInfo,
    content.documentMessage?.contextInfo,
    content.audioMessage?.contextInfo,
    content.contextInfo,
    content.messageContextInfo?.contextInfo,
    content.messageContextInfo,
  ].filter(Boolean);
  return contexts.reduce((merged, context) => ({
    ...context,
    ...merged,
    mentionedJid: [...new Set([
      ...(Array.isArray(context.mentionedJid) ? context.mentionedJid : []),
      ...(Array.isArray(merged.mentionedJid) ? merged.mentionedJid : []),
    ])],
  }), {});
}

export function obterQuoted(message) {
  const content = unwrapMessage(message);
  const contexts = [
    content?.extendedTextMessage?.contextInfo,
    content?.imageMessage?.contextInfo,
    content?.videoMessage?.contextInfo,
    content?.documentMessage?.contextInfo,
    content?.audioMessage?.contextInfo,
    content?.contextInfo,
    content?.messageContextInfo?.contextInfo,
    content?.messageContextInfo,
  ];
  const quoted = contexts.map(context => context?.quotedMessage).find(Boolean) || null;
  return unwrapMessage(quoted);
}

export function montarQuotedKey(message, key) {
  const contextInfo = extrairContextInfo(message);
  return {
    remoteJid: key.remoteJid,
    id: contextInfo.stanzaId || key.id,
    participant: contextInfo.participant || key.participant,
  };
}

export function extrairAlbumId(message) {
  const content = unwrapMessage(message?.message);
  return content?.messageContextInfo?.messageAssociation?.parentMessageKey?.id ||
    message?.message?.messageContextInfo?.messageAssociation?.parentMessageKey?.id ||
    null;
}

export function extrairComando(cleanText) {
  if (!cleanText?.startsWith('!')) return null;
  const [trigger, ...args] = cleanText.slice(1).trim().split(/\s+/);
  return trigger ? { gatilho: trigger.toLowerCase(), args } : null;
}

export function extrairMetadados(message) {
  const key = message.key;
  const contextInfo = extrairContextInfo(message);
  const remoteJid = key.remoteJid || '';
  const mentionedJids = contextInfo.mentionedJid || [];
  const botJids = [message.userJid, message.botJid].filter(Boolean);
  return {
    textoLimpo: normalizarTexto(obterTexto(message.message)),
    isGroup: remoteJid.endsWith('@g.us'),
    isMentionedBot: botJids.some(jid => mentionedJids.includes(jid)),
    isReplyToBot: botJids.includes(contextInfo.participant),
    senderJid: key.participantAlt || key.participant || key.remoteJidAlt || remoteJid,
  };
}

export function mensagemEhAntiga(message, now = Date.now()) {
  if (!message?.messageTimestamp) return false;
  return now - Number(message.messageTimestamp) * 1000 > MAX_MESSAGE_AGE_SECONDS * 1000;
}

export function ehMensagemSistema(message) {
  return Boolean(message?.message?.protocolMessage || message?.message?.senderKeyDistributionMessage);
}

export function ehMensagemStub(message) {
  return !message?.message;
}

export function ehStatusBroadcast(key) {
  return key?.remoteJid === 'status@broadcast';
}

export function ehMensagemPropria(key) {
  return Boolean(key?.fromMe);
}

export function normalizeJid(jid) {
  if (!jid) return '';
  // Remove apenas o sufixo de dispositivo (ex: :34) imediatamente antes do domínio,
  // preservando usuário e domínio (@s.whatsapp.net ou @lid).
  return jid.replace(/:(\d+)(?=@)/, '');
}
