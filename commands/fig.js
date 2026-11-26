import { config } from '../src/config.js';
import { criarFallbackDeAudio, processarMidia } from '../src/services/mediaProcessor.js';

export const nome = 'fig';
export const aliases = ['figurinha', 's', 'sticker', 'figsom'];

const wait = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds));

function declaredSize(media) {
  const content = media?.imageMessage || media?.videoMessage || media?.gifMessage;
  return Number(content?.fileLength) || 0;
}

function mediaLimit(media) {
  return media?.imageMessage ? config.maxImageBytes : config.maxVideoBytes;
}

async function sendFallback(ctx, fallback) {
  await ctx.reply({ sticker: fallback.media });
  if (config.taskDelayMs) await wait(config.taskDelayMs);
  await ctx.reply({
    audio: fallback.audio,
    mimetype: 'audio/ogg; codecs=opus',
    ptt: false,
  });
}

export async function run(ctx) {
  if (!ctx.media) {
    await ctx.reply({
      text: 'Envie uma imagem, GIF ou vídeo com a legenda !fig, ou responda a uma mídia com !fig.',
    });
    return;
  }

  const limit = mediaLimit(ctx.media);
  if (declaredSize(ctx.media) > limit) {
    await ctx.reply({
      text: `A mídia é grande demais. O limite é ${Math.floor(limit / 1024 / 1024)} MB.`,
    });
    return;
  }

  let buffer;
  try {
    buffer = await ctx.downloadMedia(limit);
  } catch (error) {
    if (error.code !== 'MEDIA_TOO_LARGE') throw error;
    await ctx.reply({ text: 'A mídia excedeu o limite durante o download.' });
    return;
  }
  if (buffer.length > limit) {
    await ctx.reply({ text: 'A mídia excedeu o limite de tamanho após o download.' });
    return;
  }

  const options = {
    packName: config.packName,
    authorName: config.authorName,
    maxInputBytes: limit,
  };
  const processed = await processarMidia(buffer, options);

  if (processed.type === 'fallback') {
    await sendFallback(ctx, processed);
    return;
  }

  try {
    await ctx.reply(processed.type === 'sound'
      ? {
          sticker: processed.media,
          mimetype: processed.mimetype,
          isAnimated: true,
          width: 512,
          height: 512,
        }
      : { sticker: processed.media });
  } catch (error) {
    if (processed.type !== 'sound') throw error;
    console.error(`[fig] Sound sticker rejected, sending fallback: ${error.message}`);
    await sendFallback(ctx, await criarFallbackDeAudio(buffer, options));
  }
}
