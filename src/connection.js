/**
 * connection.js
 * Gerencia a conexão com o WhatsApp via Baileys:
 * - Criação do socket com autenticação multi-arquivo
 * - Pareamento por código de 8 dígitos (readline)
 * - Reconexão automática em quedas de rede
 * - Tratamento de deslogado (sem loop infinito)
 */

import {
  makeWASocket,
  DisconnectReason,
  useMultiFileAuthState,
  fetchLatestBaileysVersion,
  makeCacheableSignalKeyStore,
  Browsers,
} from '@whiskeysockets/baileys';
import pino from 'pino';
import { createInterface } from 'node:readline/promises';

const logger = pino({ level: 'error' });

/**
 * Cria o socket do Baileys com as configuracoes padrao.
 * @param {string} authDir - Caminho da pasta de sessão (ex: './auth_info')
 * @param {Object} opcoes - Opcoes (versao, callbacks)
 * @param {string} opcoes.versao - Versao do Baileys (obtida via obterVersaoBaileys)
 * @param {Object} opcoes.callbacks - Callbacks de eventos
 * @returns {Promise<Object>} { sock, saveCreds }
 */
export async function criarSocket(authDir, { versao, callbacks = {} } = {}) {
  const { state, saveCreds } = await useMultiFileAuthState(authDir);

  const sock = makeWASocket({
    version: versao,
    auth: {
      creds: state.creds,
      keys: makeCacheableSignalKeyStore(state.keys, logger),
    },
    printQRInTerminal: false,
    logger,
    syncFullHistory: false,
    markOnlineOnConnect: true,
    browser: Browsers.ubuntu('Chrome'),
    getMessage: async () => undefined,
  });

  sock.ev.on('creds.update', saveCreds);

  if (callbacks.connectionUpdate) {
    sock.ev.on('connection.update', callbacks.connectionUpdate);
  }
  if (callbacks.messagesUpsert) {
    sock.ev.on('messages.upsert', callbacks.messagesUpsert);
  }

  return { sock, saveCreds };
}

/**
 * Obtem a versao mais recente do Baileys.
 * @returns {Promise<string>} Versao do Baileys
 */
export async function obterVersaoBaileys() {
  const { version } = await fetchLatestBaileysVersion();
  return version;
}

/**
 * Fluxo de autenticacao por codigo de pareamento (8 digitos).
 * Usado apenas quando nao ha sessao salva.
 * @param {Object} sock - Instância do socket Baileys
 * @param {Function} ask - Funcao para fazer perguntas no terminal (readline)
 * @returns {Promise<void>}
 */
export async function parearComCodigo(sock, ask) {
  console.log('\nNenhuma sessao salva encontrada em ./auth_info');

  const telefone = await ask(
    'Informe o numero de telefone (DDI + DDD + numero, ex: 5541999999999): '
  );

  const telefoneLimpo = telefone.replace(/\D/g, '');
  if (!telefoneLimpo) {
    console.log('Numero invalido. Encerrando.');
    process.exit(0);
  }

  console.log('\nSolicitando codigo de pareamento ao WhatsApp...');
  const codigo = await sock.requestPairingCode(telefoneLimpo);

  console.log(`
======================================================================
  CODIGO DE PAREAMENTO: ${codigo}

  No WhatsApp do celular: Configuracoes > Aparelhos vinculados >
  Vincular um aparelho > digite o codigo de 8 digitos acima.
======================================================================
`);

  const codigoDigitado = await ask('Digite aqui o codigo de 8 digitos: ');
  const codigoLimpo = codigoDigitado.replace(/\D/g, '');

  if (codigoLimpo !== codigo) {
    console.log('Codigo nao confere. Encerrando.');
    process.exit(0);
  }

  console.log('Aguardando confirmacao do pareamento no celular...');
}

/**
 * Verifica se ja existe sessao salva.
 * @param {string} authDir - Caminho da pasta de sessão
 * @returns {Promise<boolean>}
 */
export async function temSessaoSalva(authDir) {
  const { existsSync } = await import('node:fs');
  const { join } = await import('node:path');
  return existsSync(join(authDir, 'creds.json'));
}

/**
 * Configura o manipulador de atualizacao de conexao.
 * @param {Object} sock - Socket Baileys
 * @param {Function} onClose - Callback quando a conexao fecha
 * @param {Function} onOpen - Callback quando a conexao abre
 * @param {number} reconnectIntervalMs - Intervalo de reconexao em ms
 * @returns {Function} Callback para connection.update
 */
export function criarHandlerConexao(sock, { onClose, onOpen, reconnectIntervalMs = 5000 }) {
  let encerrando = false;

  return (atualizacao) => {
    const { connection, ultimaDesconexao, qr } = atualizacao;

    if (qr) {
      console.log('Codigo QR recebido (este bot usa somente codigo de pareamento).');
    }

    if (connection === 'open') {
      console.log('\n>> Conectado ao WhatsApp com sucesso! <<\n');
      if (onOpen) onOpen();
    }

    if (connection === 'close' && !encerrando) {
      const motivo =
        (ultimaDesconexao &&
          ultimaDesconexao.error &&
          ultimaDesconexao.error.reason) ||
        ultimaDesconexao?.reason ||
        '';
      console.log(`Conexao fechada: ${motivo || 'desconhecido'}`);

      // Deslogado: nao tenta reconectar em loop infinito
      if (motivo === DisconnectReason.loggedOut) {
        console.log(
          'Sessao deslogada/expirada. Delete a pasta ./auth_info e reinicie para parear novamente.'
        );
        return;
      }

      // Queda de rede: reconecta automaticamente
      console.log(`Reconectando em ${reconnectIntervalMs / 1000}s...`);
      setTimeout(() => {
        if (onClose) onClose();
      }, reconnectIntervalMs);
    }

    return { encerrando };
  };
}

/**
 * Encerra o socket e a interface de leitura graciosamente.
 * @param {Object} sock - Socket Baileys
 * @param {Object} rl - Interface readline
 */
export async function encerrarConexao(sock, rl) {
  if (rl) rl.close();
  if (sock) await sock.end();
  process.exit(0);
}
