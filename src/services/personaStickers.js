import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';

const STICKERS = Object.freeze({
  happy: '01_feliz.webp',
  annoyed: '02_irritada.webp',
  neutral: '03_neutro.webp',
  thinking: '04_pensando.webp',
  surprised: '05_surpresa.webp',
  shy: '06_escondida.webp',
  affectionate: '07_carinho.webp',
  sleepy: '08_sono.webp',
  confused: '09_bugou.webp',
  tired: '10_cansada.webp',
  excited: '11_empolgada.webp',
  answering: '12_respondendo.webp',
  hello: '13_oi.webp',
  heart: '14_coracao.webp',
  glitch: '15_glitch.webp',
  phone: '16_celular.webp',
  peek: '17_peek.webp',
  hiding: '18_escondida_2.webp',
});
const cache = new Map();
let personaStickerHashesPromise = null;
const markerPattern = new RegExp(`\\[\\[sticker:(${Object.keys(STICKERS).join('|')})\\]\\]`, 'i');
const allMarkersPattern = new RegExp(`\\[\\[sticker:(?:${Object.keys(STICKERS).join('|')})\\]\\]`, 'ig');

export function extractPersonaSticker(text) {
  if (typeof text !== 'string') return { text: '', sticker: null };
  const match = text.match(markerPattern);
  return {
    text: text.replace(allMarkersPattern, '').trim(),
    sticker: match?.[1]?.toLowerCase() || null,
  };
}

export async function loadPersonaSticker(name) {
  const filename = STICKERS[name];
  if (!filename) return null;
  if (!cache.has(name)) {
    const url = new URL(`../../assets/stickers/${filename}`, import.meta.url);
    cache.set(name, readFile(url).catch(() => null));
  }
  return cache.get(name);
}

export async function isMilaStickerMessage(message) {
  const sticker = message?.stickerMessage;
  const rawHash = sticker?.fileSha256;
  if (!rawHash) return false;
  const hash = typeof rawHash === 'string' ? rawHash : Buffer.from(rawHash).toString('base64');
  if (!personaStickerHashesPromise) {
    personaStickerHashesPromise = Promise.all(Object.values(STICKERS).map(async filename => {
      const url = new URL(`../../assets/stickers/${filename}`, import.meta.url);
      const bytes = await readFile(url);
      return createHash('sha256').update(bytes).digest('base64');
    })).then(hashes => new Set(hashes)).catch(() => new Set());
  }
  return (await personaStickerHashesPromise).has(hash);
}
