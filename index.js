import { config } from './src/config.js';
import { carregarComandos, setFallbackMessageHandler } from './src/handlers/messageHandler.js';
import { criarPersonaHandler } from './src/handlers/personaHandler.js';
import { startHealthServer } from './src/server/healthServer.js';
import { TaskQueue } from './src/services/taskQueue.js';
import { startConnection } from './src/whatsapp/connection.js';

let health;
let connection;
let shuttingDown = false;

async function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`[app] Received ${signal}; shutting down`);
  const forceExit = setTimeout(() => process.exit(1), 10000);
  forceExit.unref();

  try {
    await connection?.stop();
    await health?.close();
    clearTimeout(forceExit);
    process.exit(0);
  } catch (error) {
    console.error(`[app] Shutdown failed: ${error.message}`);
    clearTimeout(forceExit);
    process.exit(1);
  }
}

process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('unhandledRejection', reason => {
  const message = reason instanceof Error ? reason.message : String(reason);
  console.error(`[app] Unhandled rejection contained: ${message}`);
});

try {
  health = await startHealthServer({
    port: config.port,
    bindAddress: config.healthBindAddress,
    token: config.healthToken,
    pairingQrToken: config.pairingQrToken,
  });
  const comandos = await carregarComandos('./commands');
  const fila = new TaskQueue({ delayMs: config.taskDelayMs, maxBatchSize: config.maxBatchSize });
  const personaHandler = criarPersonaHandler({
    nvidiaApiKey: config.nvidiaApiKey,
    nvidiaModel: config.nvidiaModel,
    groqApiKey: config.groqApiKey,
    groqModel: config.groqModel,
    groqFallbackModel: config.groqFallbackModel,
    redisUrl: config.redisUrl,
    redisToken: config.redisToken,
    redisPrefix: 'bot-zap:persona:',
    personaHistoryMaxMessages: config.personaHistoryMaxMessages,
    personaHistoryTtlSeconds: config.personaHistoryTtlSeconds,
    personaRateLimitMs: config.personaRateLimitMs,
    creatorPhoneNumber: config.milaCreatorPhoneNumber,
  });
  setFallbackMessageHandler(personaHandler);
  connection = startConnection({
    config,
    comandos,
    fila,
    onStatusChange: status => health.setWhatsAppStatus(status),
    onReminderScheduler: schedule => personaHandler.setReminderScheduler(schedule),
    shouldIgnoreSender: senderJid => personaHandler.shouldIgnoreSender(senderJid),
  });
} catch (error) {
  console.error(`[app] Fatal startup error: ${error.message}`);
  await health?.close().catch(() => {});
  process.exitCode = 1;
}
