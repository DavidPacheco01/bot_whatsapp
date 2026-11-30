import { randomUUID } from 'node:crypto';
import { createReminderStore } from './academicReminders.js';

const INTERVAL_MS = 60_000;
const MAX_PENDING = 500;
const MAX_REMINDER_MS = 30 * 24 * 60 * 60 * 1000;
const QUEUE_KEY = 'bot-zap:personal-reminders:pending';

function parseAmount(value) {
  const wordAmounts = { um: 1, uma: 1, dois: 2, duas: 2, tres: 3, quatro: 4, cinco: 5, meia: 30 };
  const normalized = value.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase();
  return /^\d+$/.test(normalized) ? Number(normalized) : wordAmounts[normalized] || 0;
}

export function parseReminderRequest(text) {
  if (typeof text !== 'string') return null;
  const explicitIntent = /\b(?:me\s+(?:avisa|avise|lembra|lembre|chama|chame)|(?:avisa|avise|lembra|lembre|chama|chame)-me|lembrete|agend(?:a|e|ar))\b/i.test(text);
  const timePattern = /(?:daqui\s+(?:a\s+)?|em\s+)?(\d+|uma?|dois|duas|tr[eê]s|quatro|cinco|meia)\s*(segundos?|seg|s|minutos?|mins?|min|m|horas?|hrs?|hr|h|dias?|d)\b/i;
  const time = timePattern.exec(text);
  const action = /(?:^|\s)(?:dá|da)(?=\s)|\b(?:diga|diz|mande|manda|fale|fala|dê|avisa|avise|lembre|lembra|deseje|parabenize|pergunte|pergunta)\b/i.test(text);
  if (!explicitIntent && !(time && action)) return null;
  if (!time) return { intent: true, error: 'time' };
  const amount = time[1].toLowerCase() === 'meia' && /^h/i.test(time[2])
    ? 0.5
    : parseAmount(time[1]);
  const unit = time[2].toLowerCase();
  const multiplier = /^s/.test(unit) ? 1000 : /^(?:m|min)/.test(unit) ? 60_000 : /^h/.test(unit) ? 3_600_000 : 86_400_000;
  const delayMs = amount * multiplier;
  const details = text
    .replace(time[0], ' ')
    .replace(/^\s*(?:@?mila\s*[, :]\s*)/i, '')
    .replace(/^\s*(?:lembrete\s*[:,-]?\s*|me\s+(?:avisa|avise|lembra|lembre|chama|chame)\s*|(?:avisa|avise|lembra|lembre|chama|chame)-me\s*)/i, '')
    .replace(/^\s*(?:daqui\s+(?:a\s+)?|em\s+)?/i, '')
    .replace(/^\s*(?:diga|diz|mande|manda|fale|fala|avisa|avise|dê)\s+(?:que\s+)?/i, '')
    .replace(/^\s*d[áa]\s+/i, '')
    .replace(/^\s*(?:que|para|pra|sobre|de)\s+/i, '')
    .replace(/\s*,?\s*(?:por favor|pfv)\s*[.!?]*\s*$/i, '')
    .replace(/[.!?]+\s*$/, '')
    .trim();
  if (delayMs < 60_000 || delayMs > MAX_REMINDER_MS) return { intent: true, error: 'range' };
  if (!details) return { intent: true, error: 'details' };
  return { intent: true, delayMs, details: details.slice(0, 500) };
}

export function startPersonalReminders({
  redisUrl = '', redisToken = '', fetchImpl = globalThis.fetch,
  sendMessage, now = () => Date.now(), checkIntervalMs = INTERVAL_MS,
} = {}) {
  if (typeof sendMessage !== 'function') throw new TypeError('sendMessage is required');
  const store = createReminderStore({ redisUrl, redisToken, fetchImpl, scope: 'personal-reminders' });
  let closed = false;
  let running = null;

  async function schedule({ chatJid, senderJid, senderName, details, delayMs }) {
    if (!store.persistent) throw new Error('REMINDER_STORAGE_UNAVAILABLE');
    if (!chatJid || !senderJid || !details || delayMs < 60_000 || delayMs > MAX_REMINDER_MS) {
      throw new Error('INVALID_REMINDER');
    }
    const count = Number(await store.command(['ZCARD', QUEUE_KEY]) || 0);
    if (count >= MAX_PENDING) throw new Error('REMINDER_CAPACITY_REACHED');
    const reminder = {
      id: randomUUID(), chatJid, senderJid, senderName: String(senderName || '').slice(0, 50),
      details: String(details).slice(0, 500), dueAt: now() + delayMs,
    };
    await store.command(['ZADD', QUEUE_KEY, String(reminder.dueAt), JSON.stringify(reminder)]);
    console.info(`[personal-reminders] Scheduled id=${reminder.id} dueAt=${reminder.dueAt} mention=${String(reminder.senderJid).endsWith('@s.whatsapp.net')}`);
    return reminder;
  }

  async function check() {
    if (closed) return;
    if (running) return running;
    running = (async () => {
      if (!store.persistent) return;
      const due = await store.command(['ZRANGEBYSCORE', QUEUE_KEY, '-inf', String(now()), 'LIMIT', '0', '10']);
      for (const raw of due || []) {
        let reminder;
        try { reminder = JSON.parse(raw); } catch { await store.command(['ZREM', QUEUE_KEY, raw]); continue; }
        const lockKey = `${QUEUE_KEY}:lock:${reminder.id}`;
        const token = randomUUID();
        const claimed = await store.command(['SET', lockKey, token, 'NX', 'EX', '120']);
        if (claimed !== 'OK') continue;
        try {
          const canMention = reminder.senderJid?.endsWith('@s.whatsapp.net');
          const mention = canMention
            ? `@${reminder.senderJid.split('@')[0]}`
            : reminder.senderName;
          const lateByMs = now() - reminder.dueAt;
          const lateLabel = lateByMs > 2 * INTERVAL_MS
            ? ` (atrasado desde ${new Intl.DateTimeFormat('pt-BR', {
              timeZone: 'America/Sao_Paulo', dateStyle: 'short', timeStyle: 'short',
            }).format(new Date(reminder.dueAt))})`
            : '';
          await sendMessage(reminder.chatJid, {
            text: `${mention ? `${mention} ` : ''}lembrete${lateLabel}: ${reminder.details}`,
            ...(canMention ? { mentions: [reminder.senderJid] } : {}),
          });
          await store.command(['ZREM', QUEUE_KEY, raw]);
          console.info(`[personal-reminders] Sent id=${reminder.id} mention=${canMention}`);
        } catch (error) {
          console.warn(`[personal-reminders] Delivery failed id=${reminder.id} reason=${error.code || error.name || 'error'}`);
        } finally {
          const script = "if redis.call('GET', KEYS[1]) == ARGV[1] then return redis.call('DEL', KEYS[1]) else return 0 end";
          await store.command(['EVAL', script, '1', lockKey, token]).catch(() => {});
        }
      }
    })().catch(error => console.warn(`[personal-reminders] Check failed: ${error.code || error.name || 'error'}`))
      .finally(() => { running = null; });
    return running;
  }

  const timer = setInterval(() => void check(), checkIntervalMs);
  timer.unref();
  void check();
  return {
    schedule,
    check,
    async close() {
      if (closed) return;
      closed = true;
      clearInterval(timer);
      await running?.catch(() => {});
      await store.close();
    },
  };
}
