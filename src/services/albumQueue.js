/**
 * albumQueue.js
 * Gerencia cache de álbuns do WhatsApp com TTL e fila sequencial de envios.
 * Evita enviar varias figurinhas simultaneamente (Promise.all) para prevenir
 * spam/ban. Envia com delay configuravel entre cada figurinha.
 */

const ALBUM_TTL_MS = 30000; // 30 segundos
const MAX_STICKERS_PER_ALBUM = 15; // limite de seguranca por lote
const DELAY_ENTRE_STICKERS_MS = 1200; // 1,2 segundos entre envios

// albumId -> { mensagens: [], timestamp, comando, processando }
const albumCache = new Map();
// IDs de álbuns onde o comando ja foi disparado
const albunsAtivos = new Set();

/**
 * Remove álbuns expirados do cache (mais de TTL sem atividade).
 */
export function limparAlbumsExpirados() {
  const agora = Date.now();
  for (const [albumId, dados] of albumCache.entries()) {
    if (agora - dados.timestamp > ALBUM_TTL_MS) {
      albumCache.delete(albumId);
      albunsAtivos.delete(albumId);
    }
  }
}

/**
 * Adiciona uma mensagem de mídia ao cache de um álbum.
 * @param {string} albumId - ID do álbum
 * @param {Object} mensagem - Objeto completo da mensagem WA
 */
export function adicionarMensagemAlbum(albumId, mensagem) {
  limparAlbumsExpirados();
  if (!albumCache.has(albumId)) {
    albumCache.set(albumId, {
      mensagens: [],
      timestamp: Date.now(),
      comando: undefined,
      processando: false,
    });
  }
  const dados = albumCache.get(albumId);
  dados.mensagens.push(mensagem);
  dados.timestamp = Date.now();
  return dados;
}

/**
 * Marca um álbum como ativo e armazena o comando a ser executado.
 * @param {string} albumId - ID do álbum
 * @param {string} comando - Nome do comando (ex: '!fig')
 */
export function marcarAlbumAtivo(albumId, comando) {
  albunsAtivos.add(albumId);
  const dados = albumCache.get(albumId);
  if (dados) {
    dados.comando = comando;
  }
}

/**
 * Verifica se um álbum está ativo.
 * @param {string} albumId - ID do álbum
 * @returns {boolean}
 */
export function albumEstaAtivo(albumId) {
  return albunsAtivos.has(albumId);
}

/**
 * Aguarda o delay configurado entre envios de figurinha.
 */
export async function aguardarDelayEntreEnvios() {
  await new Promise((resolve) =>
    setTimeout(resolve, DELAY_ENTRE_STICKERS_MS)
  );
}

/**
 * Processa uma única mídia de álbum usando o módulo do comando.
 * @param {Object} params
 * @param {Object} params.msg - Mensagem da mídia
 * @param {string} params.comando - Comando a executar (ex: '!fig')
 * @param {Object} params.sock - Socket Baileys
 * @param {string} params.remetente - JID do remetente
 * @param {Function} params.processarMidia - Função que processa a mídia (chama comando.run)
 */
export async function processarMidiaAlbum({
  msg,
  comando,
  sock,
  remetente,
  processarMidia,
}) {
  if (!processarMidia) {
    throw new Error('processarMidia callback is required');
  }
  await processarMidia({ msg, comando, sock, remetente });
  await aguardarDelayEntreEnvios();
}

/**
 * Processa todas as mídias em cache de um álbum ativo, sequencialmente.
 * @param {Object} params
 * @param {string} params.albumId - ID do álbum
 * @param {Object} params.sock - Socket Baileys
 * @param {Function} params.processarMidia - Callback para processar cada mídia
 */
export async function processarAlbumCompleto({
  albumId,
  sock,
  processarMidia,
}) {
  limparAlbumsExpirados();
  const dados = albumCache.get(albumId);
  if (!dados || dados.processando || !albunsAtivos.has(albumId)) {
    return;
  }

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
        processarMidia,
      });
    } catch (erro) {
      console.error('[album-queue] Erro ao processar mídia do álbum:', erro.message);
    }
  }

  dados.processando = false;
}

export { albumCache, albunsAtivos, ALBUM_TTL_MS, MAX_STICKERS_PER_ALBUM, DELAY_ENTRE_STICKERS_MS };
