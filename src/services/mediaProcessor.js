import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import WebP from 'node-webpmux';
import { withTempDirectory } from '../utils/tempFile.js';

const MAX_DURATION_SECONDS = 10;
const MAX_SOUND_DURATION_SECONDS = 10;
const PROCESS_TIMEOUT_MS = 25000;
const MAX_INPUT_PIXELS = 40_000_000;
const MAX_WEBP_BYTES = 900 * 1024;

// Filtro de pixels para WebP (estático e animado) — RGBA em vez de yuva420p
const TRANSPARENT_FILTER =
  'scale=512:512:force_original_aspect_ratio=decrease:flags=lanczos,pad=512:512:(ow-iw)/2:(oh-ih)/2:color=0x00000000,format=rgba';
// A taxa de quadros é aplicada por tentativa para ajustar fluidez ao limite de tamanho.
const ANIMATED_FILTER =
  'scale=512:512:force_original_aspect_ratio=decrease:flags=lanczos,pad=512:512:(ow-iw)/2:(oh-ih)/2:color=0x00000000,format=rgba';

// Limite mais agressivo para WebP animado (~500 KB é o teto seguro do WhatsApp)
const MAX_ANIMATED_WEBP_BYTES = 480 * 1024;

// Filtro para conteúdo animado em 384x384 (fallback quando excede o limite de tamanho)
const ANIMATED_FILTER_384 =
  'scale=384:384:force_original_aspect_ratio=decrease:flags=lanczos,pad=512:512:(ow-iw)/2:(oh-ih)/2:color=0x00000000,format=rgba';

function runBinary(command, args, timeoutMs = PROCESS_TIMEOUT_MS) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { windowsHide: true, shell: false });
    const stdout = [];
    const stderr = [];
    let stdoutBytes = 0;
    let stderrBytes = 0;
    let timedOut = false;

    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGKILL');
    }, timeoutMs);

    child.stdout.on('data', chunk => {
      if (stdoutBytes >= 2 * 1024 * 1024) return;
      stdout.push(chunk);
      stdoutBytes += chunk.length;
    });
    child.stderr.on('data', chunk => {
      if (stderrBytes >= 64 * 1024) return;
      stderr.push(chunk);
      stderrBytes += chunk.length;
    });
    child.once('error', error => {
      clearTimeout(timer);
      reject(new Error(`Failed to start ${command}: ${error.message}`));
    });
    child.once('close', code => {
      clearTimeout(timer);
      const errorOutput = Buffer.concat(stderr).toString('utf8').trim();
      if (timedOut) {
        reject(new Error(`${command} timed out after ${timeoutMs}ms`));
      } else if (code !== 0) {
        reject(new Error(`${command} exited with code ${code}: ${errorOutput || 'unknown error'}`));
      } else {
        resolve(Buffer.concat(stdout).toString('utf8'));
      }
    });
  });
}
function ffmpegArguments(input, output, videoArgs) {
  return [
    '-hide_banner', '-loglevel', 'error', '-y',
    '-threads', '1', '-filter_threads', '1',
    '-i', input,
    ...videoArgs,
    output,
  ];
}

async function probeMedia(input) {
  const output = await runBinary('ffprobe', [
    '-v', 'error',
    '-show_entries', 'stream=index,codec_type,codec_name,width,height,nb_frames,duration:format=duration,size',
    '-of', 'json', input,
  ]);
  const probe = JSON.parse(output);
  const video = probe.streams?.find(stream => stream.codec_type === 'video');
  if (!video) throw new Error('The input has no video or image stream');
  if ((Number(video.width) || 0) * (Number(video.height) || 0) > MAX_INPUT_PIXELS) {
    throw new Error('Media dimensions exceed the 40 megapixel safety limit');
  }

  const duration = Number(probe.format?.duration) || 0;
  const audioStream = probe.streams?.find(stream => stream.codec_type === 'audio');
  const hasAudio = Boolean(audioStream);
  const audioDuration = Number(audioStream?.duration) || duration;

  // Counting frames decodes the entire input. Only do it for short, silent inputs
  // that might be a still image; normal videos are encoded only up to 10 seconds.
  let frames = Number(video.nb_frames) || 0;
  if (!hasAudio && duration <= 0.2 && frames === 0) {
    const countedOutput = await runBinary('ffprobe', [
      '-v', 'error', '-count_frames',
      '-show_entries', 'stream=index,codec_type,nb_read_frames',
      '-of', 'json', input,
    ]);
    const countedProbe = JSON.parse(countedOutput);
    const countedVideo = countedProbe.streams?.find(stream => stream.codec_type === 'video');
    frames = Number(countedVideo?.nb_read_frames) || 0;
  }

  const isStatic = !hasAudio && frames <= 1 && duration <= 0.2;
  return { hasAudio, isStatic, duration, audioDuration };
}

// Valida que o buffer é um WebP válido (magic bytes RIFF....WEBP)
function isValidWebP(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 12) return false;
  const riff = buffer.subarray(0, 4).toString('ascii');
  const webp = buffer.subarray(8, 12).toString('ascii');
  return riff === 'RIFF' && webp === 'WEBP';
}

async function validateWebP(buffer, label) {
  if (!isValidWebP(buffer)) {
    throw new Error(`${label}: output is not a valid WebP (bad RIFF/WEBP magic bytes)`);
  }
  return buffer;
}

function createExif(packName, authorName) {
  const exifJSON = Buffer.from(JSON.stringify({
    'sticker-pack-id': randomUUID(),
    'sticker-pack-name': packName,
    'sticker-pack-publisher': authorName,
    emojis: ['✨'],
    'android-app-store-link': '',
    'ios-app-store-link': '',
  }), 'utf8');

  // Monta o buffer TIFF EXIF sem o prefixo "Exif\0\0" (o node-webpmux já adiciona o header RIFF EXIF).
  // Estrutura TIFF little-endian:
  //   0x49 0x49 0x2A 0x00        -> TIFF header (II*, little-endian)
  //   0x08 0x00 0x00 0x00        -> offset para o primeiro IFD (8 bytes)
  //   0x01 0x00                  -> número de entradas no IFD (1)
  //   0x41 0x57                  -> tag 0x5741 ("AW" = Application-specific)
  //   0x07 0x00                  -> tipo 7 (UNDEFINED)
  //   0x00 0x00 0x00 XX          -> contagem (tamanho do JSON, 4 bytes little-endian)
  //   0x16 0x00 0x00 0x00        -> offset/valor (aponta para os dados após o IFD)
  //   <JSON UTF-8>
  const tiffHeader = Buffer.from([
    0x49, 0x49, 0x2A, 0x00,
    0x08, 0x00, 0x00, 0x00,
    0x01, 0x00,
    0x41, 0x57, 0x07, 0x00,
  ]);
  const count = Buffer.alloc(4);
  count.writeUInt32LE(exifJSON.length, 0);
  const offset = Buffer.from([0x16, 0x00, 0x00, 0x00]);

  return Buffer.concat([tiffHeader, count, offset, exifJSON]);
}

async function injectExif(buffer, options) {
  const image = new WebP.Image();
  await image.load(buffer);
  // node-webpmux já adiciona o header RIFF "EXIF" ao salvar — não prefixar "Exif\0\0" aqui.
  image.exif = createExif(options.packName, options.authorName);
  const saved = await image.save(null);
  if (!Buffer.isBuffer(saved) || !saved.length) {
    throw new Error('node-webpmux returned an empty buffer');
  }
  return saved;
}

async function encodeStatic(temp, input, options) {
  const output = temp.path('sticker.webp');
  const qualities = [80, 60, 40];
  for (const quality of qualities) {
    await runBinary('ffmpeg', ffmpegArguments(input, output, [
      '-an', '-sn', '-dn', '-frames:v', '1',
      '-vf', TRANSPARENT_FILTER,
      '-c:v', 'libwebp', '-lossless', '0', '-q:v', String(quality),
      '-compression_level', '4', '-preset', 'picture',
    ]));
    const sticker = await injectExif(await temp.read('sticker.webp'), options);
    await validateWebP(sticker, `static sticker q=${quality}`);
    if (sticker.length <= MAX_WEBP_BYTES) return sticker;
  }
  throw new Error('Static sticker exceeds 900 KB after compression');
}

async function encodeAnimated(temp, input, options) {
  const output = temp.path('sticker.webp');
  const attempts = [
    { quality: 55, fps: 15, filter: ANIMATED_FILTER, duration: MAX_DURATION_SECONDS },
    { quality: 50, fps: 12, filter: ANIMATED_FILTER, duration: MAX_DURATION_SECONDS },
    { quality: 50, fps: 10, filter: ANIMATED_FILTER, duration: MAX_DURATION_SECONDS },
    { quality: 25, fps: 8,  filter: ANIMATED_FILTER, duration: MAX_DURATION_SECONDS },
    { quality: 20, fps: 6,  filter: ANIMATED_FILTER_384, duration: MAX_DURATION_SECONDS },
  ];

  for (const { quality, fps, filter, duration } of attempts) {
    try {
      await runBinary('ffmpeg', ffmpegArguments(input, output, [
        '-an', '-sn', '-dn', '-t', String(duration),
        '-vf', `fps=${fps},${filter}`,
        '-c:v', 'libwebp', '-lossless', '0', '-q:v', String(quality),
        '-compression_level', '6', '-loop', '0', '-preset', 'default',
      ]));
    } catch (error) {
      if (!error.message.includes('timed out')) throw error;
      console.warn(`[media] Animated encode timed out at ${fps} fps; trying a lighter preset`);
      continue;
    }
    const sticker = await injectExif(await temp.read('sticker.webp'), options);
    await validateWebP(sticker, `animated sticker q=${quality} fps=${fps}`);
    if (sticker.length <= MAX_ANIMATED_WEBP_BYTES) return sticker;
  }
  throw new Error('Animated sticker exceeds 480 KB after compression');
}

async function extractAudio(temp, input, duration) {
  const output = temp.path('audio.ogg');
  await runBinary('ffmpeg', ffmpegArguments(input, output, [
    '-map', '0:a:0', '-vn', '-sn', '-dn', '-t', duration.toFixed(3),
    '-c:a', 'libopus', '-application', 'audio', '-b:a', '64k',
    '-ar', '48000', '-ac', '1', '-avoid_negative_ts', 'make_zero',
    '-map_metadata', '-1', '-f', 'ogg',
  ]));
  return temp.read('audio.ogg');
}

async function writeInput(temp, buffer, maxInputBytes) {
  if (!Buffer.isBuffer(buffer) || !buffer.length) throw new Error('Media buffer is empty');
  if (buffer.length > maxInputBytes) throw new Error('Media exceeds the configured input limit');
  await temp.write('input', buffer);
  return temp.path('input');
}

export async function processarMidia(buffer, options) {
  return withTempDirectory('media', async temp => {
    const input = await writeInput(temp, buffer, options.maxInputBytes);
    const probe = await probeMedia(input);

    if (probe.isStatic) {
      return { type: 'static', media: await encodeStatic(temp, input, options) };
    }
    if (!probe.hasAudio) {
      if (options.withSound && !probe.isStatic) return { type: 'no_audio' };
      return { type: 'animated', media: await encodeAnimated(temp, input, options) };
    }

    const media = await encodeAnimated(temp, input, options);
    if (!options.withSound) return { type: 'animated', media };
    const sourceDuration = probe.duration || probe.audioDuration || MAX_SOUND_DURATION_SECONDS;
    const soundDuration = Math.min(
      MAX_SOUND_DURATION_SECONDS,
      sourceDuration,
      probe.audioDuration || sourceDuration,
    );
    try {
      return {
        type: 'sound',
        media,
        audio: await extractAudio(temp, input, soundDuration),
        seconds: soundDuration,
      };
    } catch (error) {
      console.error(`[media] Audio extraction failed for sound sticker: ${error.message}`);
      throw error;
    }
  });
}
