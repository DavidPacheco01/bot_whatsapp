import { Sticker, StickerTypes } from 'wa-sticker-formatter';

export const nome = 'fig';
export const aliases = ['figurinha', 's', 'sticker'];

/**
 * Comando !fig / !figurinha
 *
 * Funciona em conversas privadas, grupos e subgrupos de comunidades.
 * Aceita:
 *  - imagem, GIF ou video curto (<= 10s) enviado com a legenda !fig
 *  - texto !fig respondendo (citando) uma imagem, GIF ou video curto ja enviado
 *
 * A figurinha e enviada de volta citando a mensagem de quem pediu.
 */
export async function run({
  sock,
  remetente,
  mensagem,
  chave,
  args,
  texto,
  media,
  downloadMedia,
  reply,
}) {
  if (!media) {
    await reply({
      text:
        'Envie uma imagem, GIF ou video curto com a legenda !fig, ' +
        'ou responda a uma midia ja enviada com !fig.',
    });
    return;
  }

  // Rejeita videos muito longos (limite do WhatsApp para figurinhas animadas)
  const video = media.videoMessage || media.gifMessage;
  if (video && video.seconds && video.seconds > 10) {
    await reply({
      text: 'O video e muito longo. Envie um de ate 10 segundos.',
    });
    return;
  }

  try {
    const buffer = await downloadMedia(media);

    const sticker = new Sticker(buffer, {
      type: StickerTypes.FULL,
      quality: 80,
      pack: 'COMUNIDADE DEV',
      author: 'Bot',
    });

    const webp = await sticker.toBuffer();

    // Envia a figurinha citando a mensagem de quem pedido
    await sock.sendMessage(remetente, { sticker: webp }, {
      quoted: mensagem?.key ? mensagem : {},
    });
  } catch (erro) {
    console.error('Erro ao criar figurinha:', erro);
    await reply({
      text:
        'Nao consegui converter essa midia em figurinha. ' +
        'O arquivo pode estar corrompido ou ser muito pesado. Tente outro.',
    });
  }
}
