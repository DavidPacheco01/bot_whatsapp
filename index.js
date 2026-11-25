/**
 * index.js
 * Ponto de entrada do bot WhatsApp.
 * Apenas carrega comandos e inicia a conexão.
 * Toda a lógica está separada em módulos src/.
 */

import { createInterface } from 'node:readline/promises';
import {
  criarSocket,
  obterVersaoBaileys,
  parearComCodigo,
  temSessaoSalva,
  criarHandlerConexao,
  encerrarConexao,
} from './src/connection.js';
import { criarMessageHandler, carregarComandos } from './src/handlers/messageHandler.js';
import * as albumQueue from './src/services/albumQueue.js';

const AUTH_DIR = './auth_info';
const COMMANDS_DIR = './commands';

const rl = createInterface({ input: process.stdin, output: process.stdout });
const ask = (pergunta) => rl.question(pergunta);

let sock = null;

async function iniciar() {
  // 1. Carrega comandos dinamicamente
  const comandos = await carregarComandos(COMMANDS_DIR);

  // 2. Verifica sessão salva
  const temSessao = await temSessaoSalva(AUTH_DIR);

  // 3. Obtem a versao mais recente do Baileys antes de criar o socket
  const versao = await obterVersaoBaileys();

  // 4. Cria socket com a versao obtida
  const { sock: novoSock, saveCreds } = await criarSocket(AUTH_DIR, {
    versao,
    callbacks: {
      connectionUpdate: criarHandlerConexao(null, {
        reconnectIntervalMs: 5000,
      }),
      // messagesUpsert sera definido apos criar o handler
    },
  });

  sock = novoSock;

  // 5. Cria o message handler (precisa do sock ja existente)
  const handlerMensagem = criarMessageHandler({
    sock,
    comandos,
    commandsDir: COMMANDS_DIR,
    processarMidiaAlbum: async (params) => {
      // processarMidiaAlbum agora e tratado dentro do handler via albumQueue
    },
    processarAlbumCompleto: async (params) => {
      await albumQueue.processarAlbumCompleto({
        albumId: params.albumId,
        sock,
        processarMidia: params.processarMidia,
      });
    },
  });

  // Substitui o listener de messages.upsert pelo handler real
  sock.ev.on('messages.upsert', handlerMensagem);

  // 6. Fluxo de pareamento se necessario
  if (!temSessao) {
    await parearComCodigo(sock, ask);
  }

  // 7. Graceful shutdown
  process.on('SIGINT', async () => {
    await encerrarConexao(sock, rl);
  });
}

iniciar().catch((erro) => {
  console.error('[index] Error starting bot:', erro.message);
  process.exit(1);
});
