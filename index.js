import { createInterface } from 'node:readline/promises';
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  makeWASocket,
  DisconnectReason,
  useMultiFileAuthState,
  downloadMediaMessage,
  fetchLatestBaileysVersion,
  makeCacheableSignalKeyStore,
  Browsers,
} from '@whiskeysockets/baileys';
import pino from 'pino';

const logger = pino({ level: 'error' }); // exibe falhas de descriptografia do Signal (Bad MAC, No session, etc.)
const AUTH_DIR = './auth_info';
const COMMANDS_DIR = './commands';
const MAX_IDADE_MSG_SEG = 300; // ignora mensagens mais antigas que isso (em segundos)
const RECONNECT_INTERVAL_MS = 5000;

const rl = createInterface({ input: process.stdin, output: process.stdout });
const ask = (pergunta) => rl.question(pergunta);

let sock = null;
let encerrando = false;
const comandos = new Map(); // '!nome' => modulo do comando

// Cache de IDs de mensagens enviadas pelo bot para evitar loop infinito (dupla protecao)
const mensagensEnviadasPeloBot = new Set();
const MAX_CACHE_MENSAGENS = 1000;

/**
 * Registra o ID de uma mensagem enviada pelo bot para evitar processá-la novamente.
 */
function registrarMensagemEnviada(mensagemId) {
  if (!mensagemId) return;
  mensagensEnviadasPeloBot.add(mensagemId);
  if (mensagensEnviadasPeloBot.size > MAX_CACHE_MENSAGENS) {
    // Remove o primeiro elemento inserido para nao crescer indefinidamente
    const primeiroId = mensagensEnviadasPeloBot.values().next().value;
    mensagensEnviadasPeloBot.delete(primeiroId);
  }
}

/**
 * Verifica se uma mensagem ja foi enviada pelo bot (evita loop).
 */
 function mensagemFoiEnviadaPeloBot(mensagemId) {
  return mensagemId ? mensagensEnviadasPeloBot.has(mensagemId) : false;
}

// ============================================================================
// Cache de álbuns do WhatsApp (suporte a múltiplas mídias em lote)
// ============================================================================
const ALBUM_TTL_MS = 30000; // 30 segundos
const MAX_STICKERS_PER_ALBUM = 15; // limite de segurança por lote
const DELAY_ENTRE_STICKERS_MS = 1200; // 1,2 segundos entre cada figurinha

// albumId -> { mensagens: WAMessage[], timestamp: number, comando?: string, processando: boolean }
const albumCache = new Map();
// IDs de álbuns em que o comando !fig já foi disparado
const albunsAtivos = new Set();

/**
 * Remove álbuns expirados do cache (mais de 30 segundos sem atividade).
 */
function limparAlbumsExpirados() {
  const agora = Date.now();
  for (const [albumId, dados] of albumCache.entries()) {
    if (agora - dados.timestamp > ALBUM_TTL_MS) {
      albumCache.delete(albumId);
      albunsAtivos.delete(albumId);
    }
  }
}

/**
 * Processa uma única mídia de álbum usando o módulo do comando.
 * Envia sequencialmente com delay para evitar spam/ban.
 */
async function processarMidiaAlbum({
  msg, comando, sock, remetente,
}) {
  const media = obterMediaDireta(msg.message || {});
  if (!media) return;

  const modulo = comandos.get(comando);
  if (!modulo || !modulo.run) return;

  await modulo.run({
    sock,
    remetente,
    mensagem: msg,
    chave: msg.key,
    args: [],
    texto: '!fig',
    media,
    downloadMedia: async (m) =>
      downloadMediaMessage({ key: msg.key, message: m }, 'buffer'),
    reply: async (conteudo, opcoes = {}) => {
      const resultado = await sock.sendMessage(remetente, conteudo, {
        ...opcoes,
        quoted: msg?.key ? msg : {},
      });
      registrarMensagemEnviada(resultado?.key?.id);
    },
  });

  // Delay entre figurinhas para evitar spam/ban
  await new Promise((r) => setTimeout(r, DELAY_ENTRE_STICKERS_MS));
}

/**
 * Processa todas as mídias em cache de um álbum ativo, sequencialmente.
 */
async function processarAlbumCompleto({ albumId, sock }) {
  limparAlbumsExpirados();
  const dados = albumCache.get(albumId);
  if (!dados || dados.processando || !albunsAtivos.has(albumId)) return;

  dados.processando = true;
  const comando = dados.comando;
  if (!comando) {
    dados.processando = false;
    return;
  }

  const mensagens = dados.mensagens.slice(0, MAX_STICKERS_PER_ALBUM);

  for (const msg of mensagens) {
    try {
      await processarMidiaAlbum({
        msg,
        comando,
        sock,
        remetente: msg.key.remoteJid,
      });
    } catch (erro) {
      console.error('Erro ao processar mídia do álbum:', erro);
    }
  }

  dados.processando = false;
}

/**
 * Carrega dinamicamente todos os modulos de ./commands/.
 * Cada modulo deve exportar { nome?, aliases?, run }.
 * O gatilho eh sempre o nome do arquivo (sem extensao), mais eventuais aliases.
 */
async function carregarComandos() {
  if (!existsSync(COMMANDS_DIR)) {
    console.log(`Pasta ${COMMANDS_DIR}/ nao encontrada. Nenhum comando carregado.`);
    return;
  }

  for (const arquivo of readdirSync(COMMANDS_DIR)) {
    if (!arquivo.endsWith('.js')) continue;
    const nomeArquivo = arquivo.slice(0, -3);
    try {
      const modulo = await import(pathToFileURL(join(COMMANDS_DIR, arquivo)).href);
      const exp = modulo.default || modulo;
      const nomes = new Set([nomeArquivo]);
      if (exp.aliases) {
        for (const alias of exp.aliases) nomes.add(alias);
      }
      for (const nome of nomes) comandos.set('!' + nome.toLowerCase(), exp);
      console.log(`Comando carregado: !${nomeArquivo}${exp.aliases ? ` (aliases: ${exp.aliases.join(', ')})` : ''}`);
    } catch (erro) {
      console.error(`Falha ao carregar comando ${arquivo}:`, erro.message);
    }
  }
}

function temSessaoSalva() {
  return existsSync(join(AUTH_DIR, 'creds.json'));
}

/**
 * Obtem o texto da mensagem: corpo de texto ou legenda de midia.
 */
function obterTexto(mensagem) {
  if (!mensagem) return '';
  const conversa = mensagem.conversation || mensagem.extendedTextMessage?.text || '';
  const legenda =
    mensagem.imageMessage?.caption ??
    mensagem.videoMessage?.caption ??
    mensagem.documentMessage?.caption ??
    mensagem.caption ??
    '';
  return (conversa || legenda).trim();
}

/**
 * Retorna a mensagem de midia (image/video) anexada direto na mensagem, se houver.
 */
function obterMediaDireta(mensagem) {
  if (!mensagem) return null;
  if (mensagem.imageMessage || mensagem.videoMessage || mensagem.gifMessage) return mensagem;
  return null;
}

/**
 * Retorna a mensagem citada (quoted), se houver.
 */
function obterQuoted(mensagem) {
  if (!mensagem) return null;
  return (
    mensagem.extendedTextMessage?.contextInfo?.quotedMessage ??
    mensagem.contextInfo?.quotedMessage ??
    null
  );
}

/**
 * Verifica se um objeto de mensagem contem midia de figurinha (imagem, GIF ou video).
 */
function temMediaValida(mensagem) {
  return !!(
    mensagem &&
    (mensagem.imageMessage || mensagem.videoMessage || mensagem.gifMessage)
  );
}

async function lidarComMensagem(evento) {
  const mensagem = evento.messages?.[0];
  if (!mensagem) return;

  // Filtra mensagens de sistema que nao devem ser processadas (evita poluir o console)
  if (
    mensagem.message?.protocolMessage ||
    mensagem.message?.senderKeyDistributionMessage
  ) {
    return;
  }

  // Mensagem sem conteudo (stub): imprime o JSON completo para inspecionar
  // messageStubType, remoteJidAlt, participantAlt e campos relacionados
  if (!mensagem.message) {
    console.log('[MSG-STUB]', JSON.stringify(mensagem));
    return;
  }

  const chave = mensagem.key;
  let texto = obterTexto(mensagem.message);

  // Normaliza texto: remove mençőes iniciais ao bot no formato @numero (ex: @279594586349745 !fig)
  const textoLimpo = texto.replace(/^@\d+\s+/g, '').trim();

  // Log de depuração antes de qualquer filtro de retorno
  console.log(
    `[MSG] remoteJid=${chave.remoteJid} | fromMe=${chave.fromMe} | ` +
    `keys=${JSON.stringify(Object.keys(mensagem.message || {}))} | ` +
    `texto='${texto}' | textoLimpo='${textoLimpo}'`
  );

  // Mensagens de status sao ignoradas
  if (chave.remoteJid === 'status@broadcast') return;

  // Evita loop: se a mensagem ja foi enviada pelo bot, ignora (dupla protecao)
  if (mensagemFoiEnviadaPeloBot(chave.id)) return;

  // Mensagens de aparelhos vinculados (@lid) sao aceitas normalmente
  // (sem filtro que as exclua)

  // ignora mensagens antigas acumuladas antes do bot ficar online
  const tempoMensagem = (mensagem.messageTimestamp ?? 0) * 1000;
  if (Date.now() - tempoMensagem > MAX_IDADE_MSG_SEG * 1000) return;

  // --- Detecção de álbum: extrai parentMessageKey.id da mensagem ---
  const parentMessageKey =
    mensagem.message?.messageContextInfo?.messageAssociation?.parentMessageKey;
  const albumId = parentMessageKey?.id;
  const ehAlbum = !!albumId;

  // Cacheia mídia de álbum se houver parentMessageKey
  if (ehAlbum) {
    limparAlbumsExpirados();
    if (!albumCache.has(albumId)) {
      albumCache.set(albumId, {
        mensagens: [],
        timestamp: Date.now(),
        comando: undefined,
        processando: false,
      });
    }
    const dadosAlbum = albumCache.get(albumId);
    dadosAlbum.mensagens.push(mensagem);
    dadosAlbum.timestamp = Date.now();
  }

  const remetente = chave.remoteJid;

  // Se não é comando (!), mas é mídia de álbum ativo, processa como parte do lote
  if (!textoLimpo.startsWith('!')) {
    if (ehAlbum && albunsAtivos.has(albumId)) {
      await processarMidiaAlbum({
        msg: mensagem,
        comando: albumCache.get(albumId)?.comando,
        sock,
        remetente,
      });
    }
    return;
  }

  const [gatilho, ...args] = textoLimpo.slice(1).split(/\s+/);
  const modulo = comandos.get('!' + gatilho.toLowerCase());
  if (!modulo || !modulo.run) return;

  // Se é álbum, marca como ativo e armazena o comando para processamento do lote
  if (ehAlbum) {
    albunsAtivos.add(albumId);
    const dadosAlbum = albumCache.get(albumId);
    if (dadosAlbum) {
      dadosAlbum.comando = '!' + gatilho.toLowerCase();
    }
  }

  // Descobre qual midia o comando deve processar:
  // 1) midia enviada junto com a mensagem (com a legenda !fig)
  // 2) midia de uma mensagem citada (resposta com !fig)
  const mediaDireta = obterMediaDireta(mensagem.message);
  const quoted = obterQuoted(mensagem.message);
  const mediaQuoted = temMediaValida(quoted) ? quoted : null;
  const alvoMedia = mediaDireta || mediaQuoted;

  // Monta quotedKey com participant para funcionar em grupos (@g.us)
  const contextInfo =
    mensagem.message?.extendedTextMessage?.contextInfo ||
    mensagem.message?.imageMessage?.contextInfo ||
    mensagem.message?.videoMessage?.contextInfo;

  const quotedKey = {
    remoteJid: chave.remoteJid,
    id: contextInfo?.stanzaId || chave.id,
    participant: contextInfo?.participant || chave.participant,
  };

  // Resposta a álbum inteiro com !fig: processa todas as mídias cacheadas daquele álbum
  if (quoted && quoted.albumMessage && contextInfo?.stanzaId) {
    albunsAtivos.add(contextInfo.stanzaId);
    await processarAlbumCompleto({ albumId: contextInfo.stanzaId, sock });
    return;
  }

  // Funcao de download compatível com downloadMediaMessage do Baileys.
  // Sempre passa o envelope { key, message } (nao apenas o conteudo da mensagem),
  // pois o Baileys exige esse formato para baixar mídia (direta ou citada).
  // Em grupos, o participant da quotedKey e obrigatorio para baixar mídia citada.
  async function downloadMedia(mediaObj) {
    // Mídia citada (resposta a uma imagem/video antigo): passa o quoted com quotedKey
    // Mídia direta (imagem/video enviado com legenda !fig): passa mensagem.message como message
    if (mediaObj === mediaQuoted && quoted) {
      return downloadMediaMessage({ key: quotedKey, message: quoted }, 'buffer');
    }
    return downloadMediaMessage({ key: chave, message: mensagem.message }, 'buffer');
  }

  try {
    await modulo.run({
      sock,
      remetente,
      mensagem,
      chave,
      args,
      texto,
      media: alvoMedia,
      downloadMedia,
      reply: async (conteudo, opcoes = {}) => {
        const resultado = await sock.sendMessage(remetente, conteudo, {
          ...opcoes,
          quoted: mensagem?.key ? mensagem : {},
        });
        registrarMensagemEnviada(resultado?.key?.id);
      },
    });
  } catch (erro) {
    console.error(`Erro ao executar comando !${gatilho}:`, erro);
    try {
      const resultadoErro = await sock.sendMessage(
        remetente,
        { text: 'Ocorreu um erro ao processar seu comando. Tente novamente.' },
        { quoted: mensagem?.key ? mensagem : {} }
      );
      registrarMensagemEnviada(resultadoErro?.key?.id);
    } catch (_) {
      // falha ao avisar o erro; ignora para nao derrubar o processo
    }
  }

  // Se é álbum, processa as demais mídias já cacheadas sequencialmente
  if (ehAlbum) {
    await processarAlbumCompleto({ albumId, sock });
  }
}

async function conectar() {
  const { state, saveCreds } = await useMultiFileAuthState(AUTH_DIR);
  const { version } = await fetchLatestBaileysVersion();
  sock = makeWASocket({
    version,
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

  sock.ev.on('connection.update', (atualizacao) => {
    const { connection, ultimaDesconexao, qr } = atualizacao;
    if (qr) {
      console.log('Codigo QR recebido (este bot usa somente codigo de pareamento).');
    }
    if (connection === 'open') {
      console.log('\n>> Conectado ao WhatsApp com sucesso! <<\n');
    }
    if (connection === 'close' && !encerrando) {
      const motivo =
        (ultimaDesconexao && ultimaDesconexao.error && ultimaDesconexao.error.reason) ??
        ultimaDesconexao?.reason ??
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
      console.log(`Reconectando em ${RECONNECT_INTERVAL_MS / 1000}s...`);
      setTimeout(conectar, RECONNECT_INTERVAL_MS);
    }
  });

  sock.ev.on('messages.upsert', lidarComMensagem);
}

/**
 * Fluxo de autenticacao por codigo de pareamento (8 digitos).
 * Usado apenas quando nao ha sessao salva em ./auth_info.
 */
async function parearComCodigo() {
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

  // O usuario deve digitar o mesmo codigo no celular; o socket
  // ficacao autenticado assim que o pareamento for confirmado.
  console.log('Aguardando confirmacao do pareamento no celular...');
}

async function iniciar() {
  await carregarComandos();

  if (!temSessaoSalva()) {
    await conectar(); // cria o socket (vazio) para solicitar o codigo
    await parearComCodigo();
  } else {
    await conectar();
  }
}

iniciar().catch((erro) => {
  console.error('Erro ao iniciar o bot:', erro);
  process.exit(1);
});

process.on('SIGINT', async () => {
  encerrando = true;
  rl.close();
  if (sock) await sock.end();
  process.exit(0);
});
