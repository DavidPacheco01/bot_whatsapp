import { normalizeJid } from '../utils/messageParser.js';

export const DEFAULT_CREATOR_PHONE = '5596991480298';
// Baileys/WhatsApp can expose the same Brazilian mobile in its legacy
// 12-digit form (without the extra 9 inserted after the area code).
export const DEFAULT_CREATOR_PHONE_ALIASES = ['559691480298'];
const MUTE_INTENT = /\b(?:n[aã]o\s+(?:me\s+)?(?:responda|responde|fale|fala)\s+mais|(?:para|pare)\s+de\s+(?:responder|falar))\b/i;
const UNMUTE_INTENT = /\b(?:volta|volte|pode\s+voltar|libera|libere|desbloqueia|desbloqueie|retoma|retome)\s+(?:a\s+)?(?:responder|falar)(?:\s+de\s+novo)?\b/i;
const PAUSE_INTENT = /\b(?:para|pare)\s+de\s+(?:falar|responder)\b|\b(?:fica|fique)\s+(?:quieta|em\s+sil[eê]ncio)\b|\b(?:desliga|pausa)\s+(?:a\s+)?(?:fala|resposta|mila)\b/i;
const RESUME_INTENT = /\b(?:pode\s+falar\s+de\s+novo|volta\s+a\s+falar|retoma\s+(?:a\s+)?conversa|despausa|pode\s+responder\s+(?:todo\s+mundo|normalmente))\b/i;

function digitsFromJid(value) {
  if (typeof value !== 'string') return '';
  const address = normalizeJid(value.trim());
  if (!address) return '';
  return (address.split('@')[0] || '').replace(/\D/g, '');
}

function isCreatorPhone(digits, creatorPhoneNumber) {
  const configured = [creatorPhoneNumber, ...DEFAULT_CREATOR_PHONE_ALIASES]
    .map(value => String(value || '').replace(/\D/g, ''))
    .filter(Boolean);
  return Boolean(digits && configured.includes(digits));
}

export function isMilaCreator(senderJid, creatorPhoneNumber = DEFAULT_CREATOR_PHONE) {
  return isCreatorPhone(digitsFromJid(senderJid), creatorPhoneNumber);
}

function normalizeName(value) {
  return String(value || '').trim().replace(/^@/, '').replace(/\s+/g, ' ').toLocaleLowerCase('pt-BR');
}

function resolveTarget(text, metadata = {}, creatorPhoneNumber = DEFAULT_CREATOR_PHONE) {
  const candidates = [metadata.quotedSenderJid, ...(metadata.targetMentions || [])]
    .filter(value => typeof value === 'string' && value.trim());
  const creatorDigits = [creatorPhoneNumber, ...DEFAULT_CREATOR_PHONE_ALIASES]
    .map(value => String(value || '').replace(/\D/g, ''));
  const explicitPhone = String(text || '').match(/(?:\+?\d[\d\s().-]{8,}\d)/)?.[0];
  if (explicitPhone) candidates.push(`${explicitPhone.replace(/\D/g, '')}@s.whatsapp.net`);
  const targetJid = candidates.map(normalizeJid).find(jid => {
    const digits = digitsFromJid(jid);
    return digits && !creatorDigits.includes(digits);
  });
  if (targetJid) {
    const targetName = (metadata.targetNames || []).find(item => normalizeJid(item?.jid) === targetJid)?.name;
    return { jid: targetJid, name: typeof targetName === 'string' ? targetName.slice(0, 50) : '' };
  }

  const match = String(text || '').match(/\b(?:n[aã]o\s+(?:me\s+)?(?:responda|responde|fale|fala)\s+mais|(?:para|pare)\s+de\s+(?:responder|falar)|(?:volta|volte|pode\s+voltar|libera|libere|desbloqueia|desbloqueie|retoma|retome)\s+(?:a\s+)?(?:responder|falar)(?:\s+de\s+novo)?)\s+(?:a|o|para|pra|pro|com)?\s*([\p{L}\p{N}][\p{L}\p{N} _.-]{0,48})\s*$/iu);
  const requestedName = normalizeName(match?.[1]);
  if (!requestedName || ['ninguém', 'ninguem', 'todo mundo', 'todos', 'todas'].includes(requestedName)) return null;
  const matchingPeople = (metadata.recentConversation || [])
    .filter(item => normalizeName(item?.senderName) === requestedName && typeof item?.senderJid === 'string')
    .map(item => ({ jid: normalizeJid(item.senderJid), name: String(item.senderName).slice(0, 50) }));
  const unique = [...new Map(matchingPeople.map(item => [item.jid, item])).values()];
  return unique.length === 1 && !isCreatorPhone(digitsFromJid(unique[0].jid), creatorPhoneNumber)
    ? unique[0]
    : null;
}

export function parseCreatorControl(text, metadata = {}, creatorPhoneNumber = DEFAULT_CREATOR_PHONE) {
  const value = typeof text === 'string' ? text.trim() : '';
  if (!value) return null;
  const target = resolveTarget(value, metadata, creatorPhoneNumber);

  if (UNMUTE_INTENT.test(value)) {
    if (target) return { action: 'unmute', target };
    const requestedTarget = value.match(/\b(?:volta|volte|pode\s+voltar|libera|libere|desbloqueia|desbloqueie|retoma|retome)\s+(?:a\s+)?(?:responder|falar)(?:\s+de\s+novo)?\s+(?:a|o|para|pra|pro|com)?\s*([\p{L}\p{N}][\p{L}\p{N} _.-]{0,48})\s*$/iu)?.[1];
    if (requestedTarget && !/^(?:ningu[eé]m|todo\s+mundo|todos|todas)$/iu.test(requestedTarget.trim())) {
      return { action: 'target_required', target: null };
    }
    return { action: 'resume', target: null };
  }
  if (MUTE_INTENT.test(value)) {
    if (target) return { action: 'mute', target };
    const requestedTarget = value.match(/\b(?:n[aã]o\s+(?:me\s+)?(?:responda|responde|fale|fala)\s+mais|(?:para|pare)\s+de\s+(?:responder|falar))\s+(?:a|o|para|pra|pro|com)?\s*([\p{L}\p{N}][\p{L}\p{N} _.-]{0,48})\s*$/iu)?.[1];
    if (requestedTarget && !/^(?:ningu[eé]m|todo\s+mundo|todos|todas)$/iu.test(requestedTarget.trim())) {
      return { action: 'target_required', target: null };
    }
    return { action: 'pause', target: null };
  }
  if (PAUSE_INTENT.test(value)) return { action: 'pause', target: null };
  if (RESUME_INTENT.test(value)) return { action: 'resume', target: null };
  return null;
}

export function sanitizeCreatorControls(value) {
  const mutedSenders = Array.isArray(value?.mutedSenders)
    ? [...new Set(value.mutedSenders.filter(item => typeof item === 'string' && item.includes('@')).map(normalizeJid))].slice(0, 100)
    : [];
  return {
    paused: value?.paused === true,
    mutedSenders,
    updatedAt: Number.isFinite(value?.updatedAt) ? value.updatedAt : 0,
  };
}
