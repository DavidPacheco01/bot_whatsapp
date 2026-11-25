/**
 * stickerService.js
 * Servico responsavel por converter mídia em figurinha WebP (512x512)
 * usando wa-sticker-formatter. Reutilizavel por qualquer comando.
 */

import { Sticker, StickerTypes } from 'wa-sticker-formatter';

const PACK_NAME = 'COMUNIDADE DEV';
const PACK_AUTHOR = 'Bot';
const STICKER_QUALITY = 80;

/**
 * Converte um buffer de mídia em uma figurinha WebP.
 * @param {Buffer|Uint8Array} buffer - Buffer da mídia (imagem, GIF ou vídeo)
 * @param {Object} opcoes - Opções opcionais (pack, author, type, quality)
 * @returns {Promise<Buffer>} - Buffer WebP da figurinha
 */
export async function criarFigurinha(buffer, opcoes = {}) {
  const sticker = new Sticker(buffer, {
    type: opcoes.type || StickerTypes.FULL,
    quality: opcoes.quality ?? STICKER_QUALITY,
    pack: opcoes.pack ?? PACK_NAME,
    author: opcoes.author ?? PACK_AUTHOR,
  });
  return sticker.toBuffer();
}

/**
 * Envia a figurinha para o remetente, citando a mensagem original.
 * @param {Object} sock - Instância do socket Baileys
 * @param {string} remetente - JID do remetente (remoteJid)
 * @param {Buffer} webp - Buffer WebP da figurinha
 * @param {Object} mensagem - Mensagem original para quoted
 */
export async function enviarFigurinha(sock, remetente, webp, mensagem) {
  await sock.sendMessage(remetente, { sticker: webp }, {
    quoted: mensagem?.key ? mensagem : {},
  });
}

export { PACK_NAME, PACK_AUTHOR, STICKER_QUALITY };
