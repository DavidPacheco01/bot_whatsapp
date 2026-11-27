import { config } from '../src/config.js';
import { processarMidia } from '../src/services/mediaProcessor.js';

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

async function pauseIfNeeded() {
  if (config.taskDelayMs) await wait(config.taskDelayMs);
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
  const withSound = ctx.comando === 'figsom';
  const processed = await processarMidia(buffer, { ...options, withSound });

  if (processed.type === 'no_audio') {
    await ctx.reply({ text: 'Esse vídeo não tem áudio. Use !fig para criar uma figurinha animada sem som.' });
    return;
  }

  await pauseIfNeeded();
  if (processed.type === 'sound') {
    await ctx.replySoundSticker(processed.media, processed.audio, processed.seconds);
    return;
  }
  await ctx.reply({ sticker: processed.media });
}
