import {
  Browsers,
  DisconnectReason,
  fetchLatestBaileysVersion,
  makeCacheableSignalKeyStore,
  makeWASocket,
} from '@whiskeysockets/baileys';
import pino from 'pino';
import { createInterface } from 'node:readline/promises';
import { mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import QRCode from 'qrcode';
import { createAuthState } from '../auth/authState.js';
import { criarMessageHandler } from '../handlers/messageHandler.js';
import { clearPairingQr, setPairingQr } from '../state/pairingQr.js';
import { ACADEMIC_GROUP_NAME } from '../academic/catalog.js';
import { findAcademicGroupJid, startAcademicReminders } from '../services/academicReminders.js';
import { startPersonalReminders } from '../services/personalReminders.js';

const logger = pino({ level: process.env.BAILEYS_LOG_LEVEL?.trim() || 'warn' });
const wait = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds));

// Cache limitado para retries do Baileys e respostas citadas a mídias recentes.
const MESSAGE_CACHE_TTL_MS = 30 * 60 * 1000;
const MESSAGE_CACHE_MAX = 500;

function createMessageCache() {
  const map = new Map();
  const timers = new Map();

  function evictOne() {
    const firstKey = map.keys().next().value;
    if (firstKey === undefined) return;
    const timer = timers.get(firstKey);
    if (timer) clearTimeout(timer);
    timers.delete(firstKey);
    map.delete(firstKey);
  }

  function set(key, message) {
    const id = `${key.remoteJid}:${key.id}`;
    const previousTimer = timers.get(id);
    if (previousTimer) clearTimeout(previousTimer);
    if (map.size >= MESSAGE_CACHE_MAX && !map.has(id)) evictOne();
    const timer = setTimeout(() => {
      map.delete(id);
      timers.delete(id);
    }, MESSAGE_CACHE_TTL_MS);
    timer.unref();
    map.set(id, message);
    timers.set(id, timer);
  }

  function get(key) {
    return map.get(`${key.remoteJid}:${key.id}`);
  }

  return { set, get };
}

function disconnectStatus(update) {
  const error = update.lastDisconnect?.error;
  return Number(error?.output?.statusCode || error?.data?.statusCode || error?.statusCode) || 0;
}

async function resolvePhoneNumber(configuredPhone) {
  if (configuredPhone) return configuredPhone;
  if (!process.stdin.isTTY) {
    throw new Error('PHONE_NUMBER is required for pairing in a non-interactive environment');
  }
  const readline = createInterface({ input: process.stdin, output: process.stdout });
  try {
    const answer = await readline.question('Informe o numero com DDI e DDD (somente digitos): ');
    const phone = answer.replace(/\D/g, '');
    if (phone.length < 8) throw new Error('Invalid phone number');
    return phone;
  } finally {
    readline.close();
  }
}

async function pairSocket(sock, config) {
  const phone = await resolvePhoneNumber(config.phoneNumber);
  await sock.waitForSocketOpen();
  await wait(1200);
  if (!sock.ws.isOpen) throw new Error('Socket closed before pairing');
  const code = await sock.requestPairingCode(phone);
  console.log('\n========================================');
  console.log(`PAIRING CODE: ${code}`);
  console.log('WhatsApp > Linked devices > Link a device > Link with phone number');
  console.log('========================================\n');
}

export function startConnection({ config, comandos, fila, onStatusChange, onReminderScheduler = () => {}, shouldIgnoreSender }) {
  let stopping = false;
  let attempts = 0;
  let reconnectTimer = null;
  let activeSocket = null;
  let activeAuth = null;
  let activeLease = null;
  let activeHandler = null;
  let activeAcademicReminders = null;
  let activePersonalReminders = null;
  const botJids = [];

  function scheduleReconnect() {
    if (stopping || reconnectTimer) return;
    const exponential = Math.min(30000, 1000 * 2 ** Math.min(attempts, 5));
    const delay = exponential + Math.floor(Math.random() * 500);
    attempts += 1;
    console.log(`[connection] Reconnecting in ${Math.ceil(delay / 1000)}s`);
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null;
      void connect();
    }, delay);
  }

  async function closeCurrent() {
    const handler = activeHandler;
    const academicReminders = activeAcademicReminders;
    const personalReminders = activePersonalReminders;
    const auth = activeAuth;
    const lease = activeLease;
    activeHandler = null;
    activeAcademicReminders = null;
    activePersonalReminders = null;
    activeAuth = null;
    activeLease = null;
    activeSocket = null;
    handler?.close();
    onReminderScheduler(null);
    await personalReminders?.close().catch(error => {
      console.warn(`[personal-reminders] Failed to stop scheduler: ${error.code || error.name || 'error'}`);
    });
    await academicReminders?.close().catch(error => {
      console.warn(`[academic] Failed to stop reminders: ${error.code || error.name || 'error'}`);
    });
    if (lease) await lease.release().catch(error => {
      console.error(`[connection] Failed to release WhatsApp lease: ${error.message}`);
    });
    if (auth) await auth.close().catch(error => {
      console.error(`[auth] Failed to close backend: ${error.message}`);
    });
  }

  async function connect() {
    if (stopping) return;
    onStatusChange('connecting');
    let version;
    try {
      ({ version } = await fetchLatestBaileysVersion());
    } catch (error) {
      console.error(`[connection] Version lookup failed, using bundled default: ${error.message}`);
    }
    if (stopping) return;

    try {
      const auth = await createAuthState(config);
      if (stopping) {
        await auth.close();
        return;
      }
      activeAuth = auth;
      console.log(`[connection] Using ${auth.backend} session storage`);
      if (auth.acquireConnectionLease) {
        let lease = null;
        while (!stopping && !lease) {
          lease = await auth.acquireConnectionLease(() => {
            void activeSocket?.end();
          });
          if (!lease) {
            console.log('[connection] Another instance owns the WhatsApp session; waiting for its lease');
            await wait(3000);
          }
        }
        if (stopping) {
          if (lease) await lease.release();
          await auth.close();
          return;
        }
        activeLease = lease;
        console.log('[connection] Exclusive WhatsApp session lease acquired');
      }
      const messageCache = createMessageCache();
      const sock = makeWASocket({
        ...(version ? { version } : {}),
        auth: {
          creds: auth.state.creds,
          keys: makeCacheableSignalKeyStore(auth.state.keys, logger),
        },
        logger,
        browser: Browsers.ubuntu('Chrome'),
        syncFullHistory: false,
        markOnlineOnConnect: true,
        enableRecentMessageCache: false,
        getMessage: async (key) => messageCache.get(key),
      });
      activeSocket = sock;
      activeHandler = criarMessageHandler({
        sock,
        comandos,
        fila,
        botJids,
        maxLote: config.maxBatchSize,
        messageCache,
        shouldIgnoreSender,
      });

      sock.ev.on('creds.update', () => {
        void auth.saveCreds().catch(error => {
          console.error(`[auth] Failed to persist credentials: ${error.message}`);
        });
      });
      sock.ev.on('messages.upsert', activeHandler);
      sock.ev.on('connection.update', update => {
        void (async () => {
          if (update.qr && config.whatsappPairingMode === 'qr') {
            setPairingQr(update.qr);
            const qrPath = resolve('auth_info', 'pairing-qr.png');
            await mkdir(resolve('auth_info'), { recursive: true });
            await QRCode.toFile(qrPath, update.qr, {
              errorCorrectionLevel: 'M',
              margin: 2,
              width: 512,
            });
            console.log('[pairing] QR refreshed at', qrPath);
          }
          if (update.connection === 'open') {
            clearPairingQr();
            attempts = 0;
            botJids.splice(0, botJids.length, ...[sock.user?.id, sock.user?.lid].filter(Boolean));
            onStatusChange('connected');
            console.log('[connection] WhatsApp connected');
            if (!activeAcademicReminders) {
              try {
                let groupLookupWarningShown = false;
                activeAcademicReminders = startAcademicReminders({
                  redisUrl: config.redisUrl,
                  redisToken: config.redisToken,
                  getGroupJid: async () => {
                    try {
                      if (typeof sock.groupFetchAllParticipating !== 'function') return null;
                      const groups = await sock.groupFetchAllParticipating();
                      const jid = findAcademicGroupJid(groups, ACADEMIC_GROUP_NAME);
                      if (!jid && !groupLookupWarningShown) {
                        groupLookupWarningShown = true;
                        console.warn('[academic] Target WhatsApp group not found; reminders remain pending');
                      }
                      return jid;
                    } catch (error) {
                      console.warn(`[academic] Group lookup failed: ${error.code || error.name || 'error'}`);
                      return null;
                    }
                  },
                  sendMessage: async (jid, text) => {
                    if (!activeHandler?.sendTo) throw new Error('MESSAGE_HANDLER_UNAVAILABLE');
                    await fila.enqueue(() => activeHandler.sendTo(jid, text));
                  },
                });
              } catch (error) {
                console.error(`[academic] Reminder scheduler unavailable: ${error.code || error.name || 'error'}`);
              }
            }
            if (!activePersonalReminders) {
              try {
                activePersonalReminders = startPersonalReminders({
                  redisUrl: config.redisUrl,
                  redisToken: config.redisToken,
                  sendMessage: async (jid, content) => {
                    if (!activeHandler?.sendTo) throw new Error('MESSAGE_HANDLER_UNAVAILABLE');
                    await fila.enqueue(() => activeHandler.sendTo(jid, content));
                  },
                });
                onReminderScheduler(activePersonalReminders.schedule);
              } catch (error) {
                console.error(`[personal-reminders] Scheduler unavailable: ${error.code || error.name || 'error'}`);
              }
            }
            return;
          }
          if (update.connection !== 'close') return;

          clearPairingQr();
          onStatusChange('disconnected');
          const status = disconnectStatus(update);
          console.log(`[connection] Connection closed (status ${status || 'unknown'})`);
          if (status === DisconnectReason.loggedOut) {
            console.log('[connection] Session logged out; clearing stored credentials');
            await auth.clearSession();
            attempts = 0;
          } else if (status === DisconnectReason.restartRequired) {
            console.log('[connection] Restart required after pairing; preserving session');
          }
          await closeCurrent();
          scheduleReconnect();
        })().catch(error => {
          console.error(`[connection] Update handler failed: ${error.message}`);
          void closeCurrent().finally(scheduleReconnect);
        });
      });

      if (!auth.hasSession && config.whatsappPairingMode === 'qr') {
        console.log('[pairing] Waiting for WhatsApp QR');
      } else if (!auth.hasSession) {
        void pairSocket(sock, config).catch(error => {
          console.error(`[pairing] ${error.message}`);
        });
      }
    } catch (error) {
      console.error(`[connection] Startup failed: ${error.message}`);
      onStatusChange('disconnected');
      await closeCurrent();
      scheduleReconnect();
    }
  }

  void connect();

  return {
    async stop() {
      if (stopping) return;
      stopping = true;
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
      const sock = activeSocket;
      if (sock) {
        await Promise.race([
          sock.end().catch(() => {}),
          new Promise(resolve => setTimeout(resolve, 2000)),
        ]);
      }
      await closeCurrent();
      onStatusChange('disconnected');
    },
  };
}
