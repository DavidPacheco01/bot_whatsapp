import Redis from 'ioredis';
import { randomUUID } from 'node:crypto';
import {
  BufferJSON,
  initAuthCreds,
  proto,
  useMultiFileAuthState,
} from '@whiskeysockets/baileys';
import { rm } from 'node:fs/promises';

function serialize(value) {
  return JSON.stringify(value, BufferJSON.replacer);
}

function deserialize(value) {
  return value ? JSON.parse(value, BufferJSON.reviver) : null;
}

function createRestClient(url, token) {
  const baseUrl = url.replace(/\/$/, '');
  if (!token) throw new Error('REDIS_TOKEN is required when REDIS_URL uses Upstash REST');

  async function request(path, body) {
    let lastError;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        const response = await fetch(`${baseUrl}${path}`, {
          method: 'POST',
          headers: {
            authorization: `Bearer ${token}`,
            'content-type': 'application/json',
          },
          body: JSON.stringify(body),
          signal: AbortSignal.timeout(15000),
        });
        const payload = await response.json().catch(() => null);
        if (response.ok) return payload;
        lastError = new Error(`Upstash REST returned HTTP ${response.status}`);
        if (response.status < 500 && response.status !== 429) {
          lastError.noRetry = true;
          throw lastError;
        }
      } catch (error) {
        lastError = error;
        if (error.noRetry) break;
      }
      if (attempt < 2) {
        await new Promise(resolve => setTimeout(resolve, 250 * 2 ** attempt));
      }
    }
    throw lastError;
  }

  return {
    async command(args) {
      const payload = await request('', args);
      if (payload?.error) throw new Error(`Upstash REST: ${payload.error}`);
      return payload?.result;
    },
    async pipeline(commands) {
      if (!commands.length) return [];
      const payload = await request('/pipeline', commands);
      if (!Array.isArray(payload)) throw new Error('Invalid Upstash pipeline response');
      for (const item of payload) {
        if (item?.error) throw new Error(`Upstash REST: ${item.error}`);
      }
      return payload.map(item => item.result);
    },
    close: async () => {},
  };
}

function createTcpClient(url) {
  const client = new Redis(url, {
    lazyConnect: true,
    maxRetriesPerRequest: 2,
    enableOfflineQueue: true,
    connectTimeout: 10000,
    keepAlive: 30000,
  });
  client.on('error', error => {
    console.error(`[auth] Redis connection error: ${error.message}`);
  });

  return {
    command: args => client.call(...args),
    pipeline: async commands => {
      if (!commands.length) return [];
      // ioredis Pipeline.addBatch dispatches through lowercase client methods.
      const normalized = commands.map(([name, ...args]) => [String(name).toLowerCase(), ...args]);
      const results = await client.pipeline(normalized).exec();
      return results.map(([error, result]) => {
        if (error) throw error;
        return result;
      });
    },
    async close() {
      if (client.status === 'wait') return;
      try {
        await client.quit();
      } catch {
        client.disconnect();
      }
    },
  };
}

function createRedisAuth(redisUrl, token, prefix) {
  const client = /^https?:\/\//i.test(redisUrl)
    ? createRestClient(redisUrl, token)
    : createTcpClient(redisUrl);
  const credsKey = `${prefix}creds`;
  const connectionLockKey = `${prefix}connection:lease`;
  const connectionLockTtlMs = 45000;
  const renewConnectionLockScript = "if redis.call('GET', KEYS[1]) == ARGV[1] then return redis.call('PEXPIRE', KEYS[1], ARGV[2]) else return 0 end";
  const releaseConnectionLockScript = "if redis.call('GET', KEYS[1]) == ARGV[1] then return redis.call('DEL', KEYS[1]) else return 0 end";
  const keyFor = (type, id) => `${prefix}${type}:${id}`;
  let credsWrite = Promise.resolve();
  let signalKeyWriteLogged = false;

  async function clearSession() {
    let cursor = '0';
    do {
      const result = await client.command(['SCAN', cursor, 'MATCH', `${prefix}*`, 'COUNT', 100]);
      cursor = String(result?.[0] ?? '0');
      const keys = result?.[1] || [];
      if (keys.length) await client.command(['DEL', ...keys]);
    } while (cursor !== '0');
  }

  async function acquireConnectionLease(onLost = () => {}) {
      const token = randomUUID();
      const acquired = await client.command([
        'SET', connectionLockKey, token, 'NX', 'PX', String(connectionLockTtlMs),
      ]);
      if (acquired !== 'OK') return null;

      let stopped = false;
      let renewing = false;
      let lastRenewedAt = Date.now();
      const timer = setInterval(async () => {
        if (stopped || renewing) return;
        renewing = true;
        try {
          const renewed = Number(await client.command([
            'EVAL', renewConnectionLockScript, '1', connectionLockKey, token, String(connectionLockTtlMs),
          ]));
          if (renewed !== 1) {
            stopped = true;
            clearInterval(timer);
            console.error('[connection] WhatsApp lease was lost');
            onLost();
          } else {
            lastRenewedAt = Date.now();
          }
        } catch (error) {
          console.error(`[connection] WhatsApp lease renewal failed: ${error.message}`);
          if (Date.now() - lastRenewedAt >= connectionLockTtlMs / 2) {
            stopped = true;
            clearInterval(timer);
            onLost();
          }
        } finally {
          renewing = false;
        }
      }, 15000);
      timer.unref();

      return {
        async release() {
          if (stopped) return;
          stopped = true;
          clearInterval(timer);
          await client.command([
            'EVAL', releaseConnectionLockScript, '1', connectionLockKey, token,
          ]);
        },
      };
  }

  return {
    close: client.close,
    acquireConnectionLease,
    async load() {
      const creds = deserialize(await client.command(['GET', credsKey])) || initAuthCreds();
      const state = {
        creds,
        keys: {
          async get(type, ids) {
            if (!ids.length) return {};
            let values;
            try {
              values = await client.command(['MGET', ...ids.map(id => keyFor(type, id))]);
            } catch (error) {
              console.error(`[auth] Failed to load ${type} keys from Redis: ${error.message}`);
              throw error;
            }
            const data = {};
            for (let index = 0; index < ids.length; index += 1) {
              let value = deserialize(values?.[index]);
              if (type === 'app-state-sync-key' && value) {
                value = proto.Message.AppStateSyncKeyData.fromObject(value);
              }
              data[ids[index]] = value;
            }
            return data;
          },
          async set(data) {
            const commands = [];
            for (const [type, entries] of Object.entries(data)) {
              for (const [id, value] of Object.entries(entries || {})) {
                commands.push(value
                  ? ['SET', keyFor(type, id), serialize(value)]
                  : ['DEL', keyFor(type, id)]);
              }
            }
            try {
              await client.pipeline(commands);
              if (commands.length && !signalKeyWriteLogged) {
                signalKeyWriteLogged = true;
                console.log(`[auth] Redis key store persisted ${commands.length} Signal key(s)`);
              }
            } catch (error) {
              console.error(`[auth] Failed to persist ${commands.length} Signal key(s): ${error.message}`);
              throw error;
            }
          },
          clear: clearSession,
        },
      };

      return {
        state,
        backend: 'redis',
        acquireConnectionLease,
        // QR pairing can persist a linked-device identity without setting the
        // phone-registration flag used by pairing-code sessions.
        hasSession: Boolean(creds.registered || creds.me?.id),
        saveCreds() {
          const snapshot = serialize(creds);
          credsWrite = credsWrite.catch(() => {}).then(() => client.command(['SET', credsKey, snapshot]));
          return credsWrite;
        },
        clearSession,
        close: client.close,
      };
    },
  };
}

export async function createAuthState(config) {
  if (!config.redisUrl) {
    const auth = await useMultiFileAuthState('./auth_info');
    return {
      ...auth,
      backend: 'file',
      hasSession: Boolean(auth.state.creds.registered || auth.state.creds.me?.id),
      async clearSession() {
        await rm('./auth_info', { recursive: true, force: true });
      },
      close: async () => {},
    };
  }

  const redis = createRedisAuth(config.redisUrl, config.redisToken, config.redisPrefix);
  try {
    return await redis.load();
  } catch (error) {
    console.error(`[auth] Failed to load Redis session (${error.code || error.name || 'network error'})`);
    await redis.close().catch(() => {});
    throw error;
  }
}
