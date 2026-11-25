/**
 * commands/fig.js
 * Comando !fig / !figurinha / !s / !sticker
 * Converte imagem, GIF ou vídeo curto em figurinha WebP.
 * Recebe um contexto padronizado (ctx) do messageHandler.
 */

import { criarFigurinha, enviarFigurinha } from '../src/services/stickerService.js';

export const nome = 'fig';
export const aliases = ['figurinha', 's', 'sticker'];

/**
 * Executa o comando de figurinha.
 * @param {Object} ctx - Contexto padronizado
 * @param {Object} ctx.sock - Socket Baileys
 * @param {string} ctx.remetente - JID do remetente
 * @param {Object} ctx.mensagem - Mensagem original
 * @param {Object} ctx.chave - Chave da mensagem
 * @param {Array} ctx.args - Argumentos do comando
 * @param {string} ctx.texto - Texto limpo do comando
 * @param {Object} ctx.media - Mídia alvo (direta ou citada)
 * @param {Function} ctx.downloadMedia - Função para baixar mídia
 * @param {Function} ctx.reply - Função para responder
 */
export async function run(ctx) {
  const { sock, remetente, mensagem, downloadMedia, reply } = ctx;

  if (!ctx.media) {
    await reply({
      text:
        'Send an image, GIF or short video with the caption !fig, ' +
        'or reply to a media already sent with !fig.',
    });
    return;
  }

  // Rejeita vídeos muito longos (limite do WhatsApp para figurinhas animadas)
  const video = ctx.media.videoMessage || ctx.media.gifMessage;
  if (video && video.seconds && video.seconds > 10) {
    await reply({
      text: 'The video is too long. Send one up to 10 seconds.',
    });
    return;
  }

  try {
    const buffer = await downloadMedia(ctx.media);

    const webp = await criarFigurinha(buffer, {
      type: 'full',
      quality: 80,
      pack: 'COMUNIDADE DEV',
      author: '@davhdpacheco',
    });

    // Envia a figurinha citando a mensagem de quem pediu
    await enviarFigurinha(sock, remetente, webp, mensagem);
  } catch (erro) {
    console.error('[fig] Error creating sticker:', erro.message);
    await reply({
      text:
        'Could not convert this media into a sticker. ' +
        'The file may be corrupted or too heavy. Try another one.',
    });
  }
}
