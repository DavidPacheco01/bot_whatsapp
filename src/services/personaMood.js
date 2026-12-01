const DEFAULT_STATE = Object.freeze({ joy: 55, stress: 10, affection: 50, blockedUntil: 0, updatedAt: 0 });
const STRESS_LOCK_THRESHOLD = 80;
const LOCK_DURATION_MS = 60_000;
const DECAY_INTERVAL_MS = 60_000;

const INSULTS = [
  { pattern: /\b(?:vai\s+(?:se\s+)?f(?:o|u)der|vai\s+tomar\s+no\s+cu|cala\s+a\s+boca|vtnc|vsf|filha\s+da\s+puta|puta\s+que\s+pariu)\b/i, amount: 34 },
  { pattern: /\b(?:burra?|idiota|imbecil|lixo|boc[oó]|in[uú]til|chata|insuport[aá]vel|desgra[cç]ada?)\b/i, amount: 22 },
  { pattern: /\b(?:tu|voc[eê]|vc|c[eê])\s+(?:s[oó]\s+)?(?:t[aá]|falou|fala|f[aá])\s+(?:muita\s+)?(?:besteira|merda|bobagem)\b/i, amount: 16 },
];
const COMPLIMENTS = /\b(?:linda|diva|fofa|querida|maravilhosa|perfeita|inteligente|te\s+amo|amo\s+voc[eê]|obrigad[oa]|arrasou)\b/i;
const FRIENDLY_LAUGHTER = /\b(?:kkk+|haha+|hahaha+|kkkk+)\b/i;

function clamp(value) {
  return Math.max(0, Math.min(100, value));
}

function validState(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  return ['joy', 'stress', 'affection', 'blockedUntil', 'updatedAt']
    .every(key => Number.isFinite(value[key]));
}

function decay(state, now) {
  const elapsedMinutes = Math.floor(Math.max(0, now - state.updatedAt) / DECAY_INTERVAL_MS);
  if (!elapsedMinutes) return { ...state, updatedAt: now };
  const stress = Math.max(DEFAULT_STATE.stress, state.stress - 3 * elapsedMinutes);
  const joy = state.joy + Math.sign(DEFAULT_STATE.joy - state.joy) * Math.min(Math.abs(DEFAULT_STATE.joy - state.joy), 2 * elapsedMinutes);
  const affection = state.affection + Math.sign(DEFAULT_STATE.affection - state.affection) * Math.min(Math.abs(DEFAULT_STATE.affection - state.affection), elapsedMinutes);
  return { ...state, stress, joy, affection, updatedAt: now };
}

export function avaliarHumor(texto, previousState, now = Date.now()) {
  const prior = validState(previousState) ? previousState : { ...DEFAULT_STATE, updatedAt: now };
  if (prior.blockedUntil > now) {
    return { state: prior, blocked: true, newlyBlocked: false, resumed: false, changed: false };
  }

  const resumed = prior.blockedUntil > 0 && prior.blockedUntil <= now;
  let state = decay(prior, now);
  if (resumed) state.blockedUntil = 0;
  const content = typeof texto === 'string' ? texto.trim() : '';
  const insult = INSULTS.find(item => item.pattern.test(content));
  let changed = resumed;

  if (insult) {
    state.stress = clamp(state.stress + insult.amount);
    state.affection = clamp(state.affection - 3);
    changed = true;
  } else if (COMPLIMENTS.test(content)) {
    state.joy = clamp(state.joy + 8);
    state.affection = clamp(state.affection + 6);
    state.stress = clamp(state.stress - 5);
    changed = true;
  } else if (FRIENDLY_LAUGHTER.test(content)) {
    state.joy = clamp(state.joy + 3);
    state.affection = clamp(state.affection + 2);
    changed = true;
  }

  let newlyBlocked = false;
  if (state.stress >= STRESS_LOCK_THRESHOLD) {
    state.blockedUntil = now + LOCK_DURATION_MS;
    // The short break also cools the conversation, so one outburst cannot
    // immediately trigger another lock when the person returns.
    state.stress = 30;
    newlyBlocked = true;
    changed = true;
  }

  return { state, blocked: false, newlyBlocked, resumed, changed };
}

export function formatarContextoHumor(state) {
  if (!validState(state)) return '';
  const level = state.stress >= 60 ? 'irritada' : state.joy >= 75 ? 'animada' : state.affection >= 70 ? 'à vontade e carinhosa' : 'tranquila';
  return `Estado atual com esta pessoa: alegria ${Math.round(state.joy)}/100, estresse ${Math.round(state.stress)}/100, carinho ${Math.round(state.affection)}/100 (${level}). Use isso só como nuance: leia a mensagem atual e o contexto antes de reagir; gentileza continua sendo gentileza, brincadeira é recíproca e irritação não autoriza crueldade.`;
}

export const HUMOR_LOCK_MESSAGE = 'Tá, chega 😤 Tu me estressou de verdade. Vou ficar um minutinho sem te responder; depois a gente conversa.';
