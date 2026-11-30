import { randomUUID } from 'node:crypto';
import Redis from 'ioredis';
import { ACADEMIC_ASSIGNMENTS } from '../academic/catalog.js';

const CHECK_INTERVAL_MS = 60_000;
const CLAIM_TTL_SECONDS = 300;
const SENT_TTL_SECONDS = 60 * 60 * 24 * 400;
const localClaims = new Set();

function localDateInZone(date, timeZone) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(date);
  const values = Object.fromEntries(parts.map(part => [part.type, part.value]));
  return `${values.year}-${values.month}-${values.day}`;
}

function localTimeInZone(date, timeZone) {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone,
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(date);
  const values = Object.fromEntries(parts.map(part => [part.type, part.value]));
  return `${values.hour}:${values.minute}`;
}

function dateOffset(date, offsetDays) {
  const [year, month, day] = date.split('-').map(Number);
  const shifted = new Date(Date.UTC(year, month - 1, day + offsetDays));
  return shifted.toISOString().slice(0, 10);
}

export function shouldSendAcademicReminder(assignment, now = new Date(), daysBefore = 1) {
  return localDateInZone(now, assignment.timeZone) === dateOffset(assignment.dueDate, -daysBefore) &&
    localTimeInZone(now, assignment.timeZone) >= '09:00';
}

export function normalizeGroupSubject(subject) {
  return String(subject || '')
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .toLocaleLowerCase('pt-BR')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

export function findAcademicGroupJid(groups, subject) {
  if (!groups || typeof groups !== 'object') return null;
  const wanted = normalizeGroupSubject(subject);
  if (!wanted) return null;
  const matches = Object.entries(groups)
    .filter(([, metadata]) => normalizeGroupSubject(metadata?.subject) === wanted)
    .map(([jid]) => jid);
  return matches.length === 1 ? matches[0] : null;
}

export function createReminderStore({ redisUrl, redisToken, fetchImpl, scope = 'academic' }) {
  if (!redisUrl) {
    return {
      persistent: false,
      command: async () => null,
      close: async () => {},
    };
  }

  if (/^https?:\/\//i.test(redisUrl)) {
    if (!redisToken) throw new Error('REDIS_TOKEN_REQUIRED');
    const baseUrl = redisUrl.replace(/\/$/, '');
    return {
      persistent: true,
      async command(args) {
        const response = await fetchImpl(baseUrl, {
          method: 'POST',
          headers: {
            authorization: `Bearer ${redisToken}`,
            'content-type': 'application/json',
          },
          body: JSON.stringify(args),
          signal: AbortSignal.timeout(5000),
        });
        const payload = await response.json().catch(() => null);
        if (!response.ok || payload?.error) throw new Error('REDIS_REST_ERROR');
        return payload?.result;
      },
      close: async () => {},
    };
  }

  const client = new Redis(redisUrl, {
    lazyConnect: true,
    maxRetriesPerRequest: 1,
    enableOfflineQueue: false,
    connectTimeout: 5000,
    keepAlive: 30000,
    retryStrategy: attempts => attempts <= 3 ? attempts * 500 : null,
  });
  client.on('error', error => {
    console.warn(`[${scope}] Redis reminder connection error: ${error.code || error.name || 'error'}`);
  });
  return {
    persistent: true,
    async command(args) {
      if (client.status === 'wait') await client.connect();
      return client.call(...args);
    },
    async close() {
      if (client.status === 'wait' || client.status === 'end') return;
      await client.quit().catch(() => client.disconnect());
    },
  };
}

export function startAcademicReminders({
  getGroupJid,
  sendMessage,
  redisUrl = '',
  redisToken = '',
  fetchImpl = globalThis.fetch,
  assignments = ACADEMIC_ASSIGNMENTS,
  now = () => new Date(),
  checkIntervalMs = CHECK_INTERVAL_MS,
} = {}) {
  if (typeof getGroupJid !== 'function' || typeof sendMessage !== 'function') {
    throw new TypeError('getGroupJid and sendMessage are required');
  }
  const store = createReminderStore({ redisUrl, redisToken, fetchImpl });
  let closed = false;
  let runningCheck = null;
  let warnedAboutLocalState = false;

  async function claim(assignment, reminder) {
    const reminderKey = reminder.daysBefore === 1
      ? assignment.id
      : `${assignment.id}:${reminder.id}`;
    if (localClaims.has(reminderKey)) return null;
    if (!store.persistent) {
      localClaims.add(reminderKey);
      let completed = false;
      return {
        release: async () => { if (!completed) localClaims.delete(reminderKey); },
        complete: async () => { completed = true; },
      };
    }

    const sentKey = `bot-zap:academic:reminder:${reminderKey}:sent`;
    const lockKey = `bot-zap:academic:reminder:${reminderKey}:lock`;
    if (await store.command(['GET', sentKey])) {
      localClaims.add(reminderKey);
      return null;
    }

    const token = randomUUID();
    const acquired = await store.command([
      'SET', lockKey, token, 'NX', 'EX', String(CLAIM_TTL_SECONDS),
    ]);
    if (acquired !== 'OK') return null;
    localClaims.add(reminderKey);
    let completed = false;

    return {
      async complete() {
        completed = true;
        try {
          await store.command(['SET', sentKey, '1', 'EX', String(SENT_TTL_SECONDS)]);
        } catch (error) {
          console.warn(`[academic] Reminder sent state was not persisted: ${error.code || error.name || 'error'}`);
        }
      },
      async release() {
        if (!completed) localClaims.delete(reminderKey);
        const script = "if redis.call('GET', KEYS[1]) == ARGV[1] then return redis.call('DEL', KEYS[1]) else return 0 end";
        await store.command(['EVAL', script, '1', lockKey, token]);
      },
    };
  }

  async function runCheck() {
    try {
      const today = now();
      const due = assignments.flatMap(assignment => (assignment.reminders || [{
        id: 'day-before',
        daysBefore: 1,
        text: assignment.reminderText,
      }])
        .filter(reminder => shouldSendAcademicReminder(assignment, today, reminder.daysBefore))
        .map(reminder => ({ assignment, reminder })));
      if (!due.length) return;

      for (const { assignment, reminder } of due) {
        let claimState;
        try {
          claimState = await claim(assignment, reminder);
        } catch (error) {
          console.warn(`[academic] Reminder state unavailable: ${error.code || error.name || 'error'}`);
          continue;
        }
        if (!claimState) continue;

        try {
          const groupJid = await getGroupJid();
          if (!groupJid) continue;
          if (!store.persistent && !warnedAboutLocalState) {
            warnedAboutLocalState = true;
            console.warn('[academic] REDIS_URL is missing; reminder deduplication is process-local');
          }
          await sendMessage(groupJid, reminder.text);
          await claimState.complete();
          console.log(`[academic] Reminder sent assignment=${assignment.id} reminder=${reminder.id}`);
        } catch (error) {
          console.error(`[academic] Reminder send failed assignment=${assignment.id} reminder=${reminder.id} reason=${error.code || error.name || 'error'}`);
        } finally {
          await claimState.release().catch(() => {});
        }
      }
    } catch (error) {
      console.warn(`[academic] Reminder check failed: ${error.code || error.name || 'error'}`);
    }
  }

  function check() {
    if (closed) return Promise.resolve();
    if (runningCheck) return runningCheck;
    runningCheck = runCheck().finally(() => { runningCheck = null; });
    return runningCheck;
  }

  const timer = setInterval(() => void check(), checkIntervalMs);
  timer.unref();
  void check();

  return {
    async close() {
      if (closed) return;
      closed = true;
      clearInterval(timer);
      await runningCheck?.catch(() => {});
      await store.close();
    },
    check,
  };
}
