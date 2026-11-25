/**
 * messageParser.js
 * Funcoes puras para extrair e normalizar dados de mensagens WhatsApp (Baileys).
 * Nenha dependencia do socket; facil de testar isoladamente.
 */

const MAX_MSG_AGE_SEG = 300;

/**
 * Extrai o texto da mensagem: corpo de texto ou legenda de midia.
 * Ordem: conversation > extendedTextMessage.text > image/video/document caption > caption
 */
export function obterTexto(mensagem) {
  if (!mensagem) return '';
  const conversa =
    mensagem.conversation || mensagem.extendedTextMessage?.text || '';
  const legenda =
    mensagem.imageMessage?.caption ??
    mensagem.videoMessage?.caption ??
    mensagem.documentMessage?.caption ??
    mensagem.caption ??
    '';
  return (conversa || legenda).trim();
}

/**
 * Remove mencoes iniciais ao bot no formato @numero (ex: @279594586349745 !fig -> !fig).
 */
export function normalizarTexto(texto) {
  if (!texto) return '';
  return texto.replace(/^@\d+\s+/g, '').trim();
}

/**
 * Retorna o objeto de midia anexado diretamente na mensagem, se houver.
 */
export function obterMediaDireta(mensagem) {
  if (!mensagem) return null;
  if (
    mensagem.imageMessage ||
    mensagem.videoMessage ||
    mensagem.gifMessage
  ) {
    return mensagem;
  }
  return null;
}

/**
 * Retorna a mensagem citada (quoted), se houver.
 */
export function obterQuoted(mensagem) {
  if (!mensagem) return null;
  return (
    mensagem.extendedTextMessage?.contextInfo?.quotedMessage ??
    mensagem.contextInfo?.quotedMessage ??
    null
  );
}

/**
 * Verifica se um objeto de mensagem contem midia valida (imagem, GIF ou video).
 */
export function temMediaValida(mensagem) {
  return !!(
    mensagem &&
    (mensagem.imageMessage || mensagem.videoMessage || mensagem.gifMessage)
  );
}

/**
 * Extrai o ID do album (parentMessageKey.id) de mensagens de lote do WhatsApp.
 */
export function extrairAlbumId(mensagem) {
  if (!mensagem) return null;
  const parentKey =
    mensagem.message?.messageContextInfo?.messageAssociation
      ?.parentMessageKey;
  return parentKey?.id || null;
}

/**
 * Extrai o contextInfo disponível na mensagem (para montar quotedKey em grupos).
 * Procura em extendedTextMessage, imageMessage e videoMessage.
 */
export function extrairContextInfo(mensagem) {
  if (!mensagem || !mensagem.message) return {};
  return (
    mensagem.message.extendedTextMessage?.contextInfo ||
    mensagem.message.imageMessage?.contextInfo ||
    mensagem.message.videoMessage?.contextInfo ||
    {}
  );
}

/**
 * Montar a chave de resposta (quotedKey) para grupos (@g.us).
 * Inclui participant extraído do contextInfo quando disponível.
 */
export function montarQuotedKey(mensagem, chave) {
  const contextInfo = extrairContextInfo(mensagem);
  return {
    remoteJid: chave.remoteJid,
    id: contextInfo.stanzaId || chave.id,
    participant: contextInfo.participant || chave.participant,
  };
}

/**
 * Verifica se a mensagem é antiga demais (mais de MAX_MSG_AGE_SEG segundos).
 */
export function mensagemEhAntiga(mensagem) {
  if (!mensagem) return true;
  const tempoMensagem = (mensagem.messageTimestamp ?? 0) * 1000;
  return Date.now() - tempoMensagem > MAX_MSG_AGE_SEG * 1000;
}

/**
 * Verifica se a mensagem eh de sistema (protocolo / distribuicao de chaves).
 */
export function ehMensagemSistema(mensagem) {
  if (!mensagem || !mensagem.message) return false;
  return !!(
    mensagem.message.protocolMessage ||
    mensagem.message.senderKeyDistributionMessage
  );
}

/**
 * Verifica se a mensagem nao tem conteudo (stub).
 */
export function ehMensagemStub(mensagem) {
  if (!mensagem || !mensagem.message) return true;
  return false;
}

/**
 * Extrai o remetente (remoteJid) da chave da mensagem.
 */
export function obterRemetente(chave) {
  return chave?.remoteJid;
}

/**
 * Verifica se a mensagem eh do proprio bot.
 */
export function ehMensagemPropria(chave) {
  return !!chave?.fromMe;
}

/**
 * Verifica se eh uma mensagem de status.
 */
export function ehStatusBroadcast(chave) {
  return chave?.remoteJid === 'status@broadcast';
}

/**
 * Extrai gatilho e args de um texto de comando (ex: '!fig arg1 arg2').
 */
export function extrairComando(textoLimpo) {
  if (!textoLimpo.startsWith('!')) return null;
  const [gatilho, ...args] = textoLimpo.slice(1).split(/\s+/);
  return { gatilho: gatilho?.toLowerCase(), args };
}
