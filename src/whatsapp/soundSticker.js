import { createCipheriv, createHash, createHmac, timingSafeEqual } from 'node:crypto';
import {
  generateWAMessageFromContent,
  getMediaKeys,
  prepareWAMessageMedia,
  proto,
} from '@whiskeysockets/baileys';

const FIELD_STICKER = 26;
const FIELD_SOUND_STICKER_MARKER = 24;
const FIELD_STICKER_AUDIO = 26;
const FIELD_FUTURE_PROOF_MESSAGE = 1;
const FIELD_SOUND_WRAPPER = 134;
const SIDECAR_CHUNK_BYTES = 64 * 1024;
const SOUND_STICKER_BYTES = Symbol.for('bot-zap.sound-sticker-bytes');

function varint(value) {
  const bytes = [];
  do {
    let byte = value % 128;
    value = Math.floor(value / 128);
    if (value) byte |= 0x80;
    bytes.push(byte);
  } while (value);
  return Buffer.from(bytes);
}

function lengthField(field, payload) {
  return Buffer.concat([varint(field * 8 + 2), varint(payload.length), payload]);
}

function buildSoundStickerWrapper(sticker, audio) {
  const stickerBytes = Buffer.concat([
    proto.Message.StickerMessage.encode(sticker).finish(),
    varint(FIELD_SOUND_STICKER_MARKER * 8),
    varint(0),
    lengthField(FIELD_STICKER_AUDIO, proto.Message.AudioMessage.encode(audio).finish()),
  ]);
  return lengthField(FIELD_FUTURE_PROOF_MESSAGE, lengthField(FIELD_STICKER, stickerBytes));
}

let encoderInstalled = false;

function installSoundStickerEncoder() {
  if (encoderInstalled) return;
  const original = proto.Message.encode;
  proto.Message.encode = function encode(message, writer) {
    const wrapper = message?.[SOUND_STICKER_BYTES];
    if (!wrapper) return original.call(proto.Message, message, writer);
    const { stickerMessage: _stickerForBaileys, ...rest } = message;
    return original.call(proto.Message, rest, writer)
      .uint32(FIELD_SOUND_WRAPPER * 8 + 2)
      .bytes(wrapper);
  };
  encoderInstalled = true;
}

async function createStreamingSidecar(audio, mediaKey, fileEncSha256) {
  const { iv, cipherKey, macKey } = await getMediaKeys(Buffer.from(mediaKey), 'audio');
  if (!iv || !cipherKey || !macKey) throw new Error('Não consegui derivar as chaves do áudio.');

  const cipher = createCipheriv('aes-256-cbc', cipherKey, iv);
  const encrypted = Buffer.concat([cipher.update(audio), cipher.final()]);
  const mac = createHmac('sha256', macKey).update(iv).update(encrypted).digest().subarray(0, 10);
  const encryptedHash = createHash('sha256').update(encrypted).update(mac).digest();
  const expectedHash = Buffer.from(fileEncSha256);
  if (encryptedHash.length !== expectedHash.length || !timingSafeEqual(encryptedHash, expectedHash)) {
    throw new Error('O áudio cifrado não confere com o arquivo enviado ao WhatsApp.');
  }

  const chunks = [];
  for (let offset = 0; offset < encrypted.length; offset += SIDECAR_CHUNK_BYTES) {
    const previous = offset === 0 ? iv : encrypted.subarray(offset - 16, offset);
    chunks.push(createHmac('sha256', macKey)
      .update(previous)
      .update(encrypted.subarray(offset, offset + SIDECAR_CHUNK_BYTES))
      .digest().subarray(0, 10));
  }
  return Buffer.concat(chunks);
}

export async function createSoundStickerMessage(sock, remoteJid, stickerBuffer, audioBuffer, seconds, quoted) {
  if (!sock.user?.id) throw new Error('WhatsApp ainda não está conectado.');
  const uploadOptions = { upload: sock.waUploadToServer, mediaUploadTimeoutMs: 60_000 };
  const visual = await prepareWAMessageMedia({
    sticker: stickerBuffer,
    isAnimated: true,
    width: 512,
    height: 512,
  }, uploadOptions);
  const sound = await prepareWAMessageMedia({
    audio: audioBuffer,
    mimetype: 'audio/ogg; codecs=opus',
    seconds: Math.max(1, Math.ceil(seconds)),
  }, uploadOptions);

  const stickerMessage = visual.stickerMessage;
  const audioMessage = sound.audioMessage;
  if (!stickerMessage?.fileSha256 || !audioMessage?.mediaKey || !audioMessage.fileEncSha256) {
    throw new Error('Falha ao preparar as mídias da figurinha com som.');
  }
  audioMessage.streamingSidecar = await createStreamingSidecar(
    audioBuffer,
    audioMessage.mediaKey,
    audioMessage.fileEncSha256,
  );

  const outgoing = generateWAMessageFromContent(remoteJid, visual, {
    userJid: sock.user.id,
    quoted,
  });
  if (!outgoing.message?.stickerMessage || !outgoing.key?.id) {
    throw new Error('Falha ao montar a mensagem da figurinha com som.');
  }
  outgoing.message.stickerMessage.isAnimated = true;
  outgoing.message[SOUND_STICKER_BYTES] = buildSoundStickerWrapper(stickerMessage, audioMessage);
  installSoundStickerEncoder();
  return outgoing;
}
