/**
 * messageHandler.js
 * Orquestracao do evento messages.upsert.
 * - Carrega comandos dinamicamente de ./commands/
 * - Aplica filtros (sistema, stub, status, loop, idade, fromMe)
 * - Detecta álbuns e gerencia lotes
 * - Monta um contexto padronizado (ctx) para os comandos
 */

import * as parser from '../utils/messageParser.js';
import * as albumQueue from '../services/albumQueue.js';
import { downloadMediaMessage } from '@whiskeysockets/baileys';
import { existsSync } from 'node:fs';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const MAX_CACHE_MENSAGENS = 1000;
const mensagensEnviadasPeloBot = new Set();

/**
 * Registra ID de mensagem enviada pelo bot para evitar loop.
 */
function registrarMensagemEnviada(mensagemId) {
  if (!mensagemId) return;
  mensagensEnviadasPeloBot.add(mensagemId);
  if (mensagensEnviadasPeloBot.size > MAX_CACHE_MENSAGENS) {
    const primeiroId = mensagensEnviadasPeloBot.values().next().value;
    mensagensEnviadasPeloBot.delete(primeiroId);
  }
}

function mensagemFoiEnviadaPeloBot(mensagemId) {
  return mensagemId ? mensagensEnviadasPeloBot.has(mensagemId) : false;
}

/**
 * Carrega dinamicamente todos os modulos de ./commands/.
 * @param {string} commandsDir - Caminho da pasta de comandos
 * @returns {Map} Map de comandos ('!nome' => modulo)
 */
export async function carregarComandos(commandsDir) {
  const comandos = new Map();

  if (!existsSync(commandsDir)) {
    console.log(
      `[message-handler] Folder ${commandsDir}/ not found. No commands loaded.`
    );
    return comandos;
  }

  for (const arquivo of readdirSync(commandsDir)) {
    if (!arquivo.endsWith('.js')) continue;
    const nomeArquivo = arquivo.slice(0, -3);
    try {
      const modulo = await import(
        pathToFileURL(join(commandsDir, arquivo)).href
      );
      const exp = modulo.default || modulo;
      const nomes = new Set([nomeArquivo]);
      if (exp.aliases) {
        for (const alias of exp.aliases) nomes.add(alias);
      }
      for (const nome of nomes) {
        comandos.set('!' + nome.toLowerCase(), exp);
      }
      console.log(
        `[message-handler] Command loaded: !${nomeArquivo}${
          exp.aliases ? ` (aliases: ${exp.aliases.join(', ')})` : ''
        }`
      );
    } catch (erro) {
      console.error(
        `[message-handler] Failed to load command ${arquivo}:`,
        erro.message
      );
    }
  }
  return comandos;
}

/**
 * Cria o handler para mensagens recebidas.
 * @param {Object} params
 * @param {Object} params.sock - Socket Baileys
 * @param {Map} params.comandos - Map de comandos carregados
 * @param {string} params.commandsDir - Caminho da pasta de comandos
 * @param {Function} params.processarMidiaAlbum - Callback do albumQueue
 * @param {Function} params.processarAlbumCompleto - Callback do albumQueue
 * @returns {Function} Handler para sock.ev.on('messages.upsert', handler)
 */
export function criarMessageHandler({
  sock,
  comandos,
  commandsDir,
  processarMidiaAlbum,
  processarAlbumCompleto,
}) {
  async function baixarMedia(mediaObj, chave, mensagem) {
    return downloadMediaMessage(
      { key: chave, message: mediaObj },
      'buffer'
    );
  }

  async function baixarMediaQuoted(quoted, quotedKey) {
    return downloadMediaMessage({ key: quotedKey, message: quoted }, 'buffer');
  }

  async function handler(evento) {
    const mensagem = evento.messages?.[0];
    if (!mensagem) return;

    // Filtra mensagens de sistema
    if (parser.ehMensagemSistema(mensagem)) {
      return;
    }

    // Filtra mensagens sem conteúdo (stub)
    if (!mensagem.message) {
      console.log('[MSG-STUB]', JSON.stringify(mensagem));
      return;
    }

    const chave = mensagem.key;
    let texto = parser.obterTexto(mensagem.message);
    const textoLimpo = parser.normalizarTexto(texto);

    // Log de depuração em inglês
    console.log(
      `[MSG] remoteJid=${chave.remoteJid} | fromMe=${chave.fromMe} | ` +
        `keys=${JSON.stringify(Object.keys(mensagem.message || {}))} | ` +
        `texto='${texto}' | textoLimpo='${textoLimpo}'`
    );

    // Mensagens de status são ignoradas
    if (parser.ehStatusBroadcast(chave)) return;

    // Evita loop: se a mensagem já foi enviada pelo bot, ignora
    if (mensagemFoiEnviadaPeloBot(chave.id)) return;

    // Ignora mensagens antigas acumuladas
    if (parser.mensagemEhAntiga(mensagem)) return;

    const remetente = parser.obterRemetente(chave);

    // Detecção de álbum: extrai parentMessageKey.id
    const albumId = parser.extrairAlbumId(mensagem);
    const ehAlbum = !!albumId;

    // Cacheia mídia de álbum se houver parentMessageKey
    if (ehAlbum) {
      albumQueue.adicionarMensagemAlbum(albumId, mensagem);
    }

    // Se não é comando (!), mas é mídia de álbum ativo, processa como parte do lote
    if (!textoLimpo.startsWith('!')) {
      if (ehAlbum && albumQueue.albumEstaAtivo(albumId)) {
        const dadosAlbum = albumQueue.albumCache.get(albumId);
        await processarMidiaAlbum({
          msg: mensagem,
          comando: dadosAlbum?.comando,
          sock,
          remetente,
          processarMidia: async ({ msg, comando, sock: s, remetente: rem }) => {
            const modulo = comandos.get(comando);
            if (!modulo || !modulo.run) return;

            const media = parser.obterMediaDireta(msg.message || {});
            if (!media) return;

            const mediaObj = media;
            const buffer = await baixarMedia(
              mediaObj,
              msg.key,
              msg
            );

            const { criarFigurinha, enviarFigurinha } =
              await import('../services/stickerService.js');
            const webp = await criarFigurinha(buffer);
            await enviarFigurinha(s, rem, webp, msg);
            registrarMensagemEnviada(msg.key?.id);
          },
        });
      }
      return;
    }

    // Extrai gatilho do comando
    const comandoInfo = parser.extrairComando(textoLimpo);
    if (!comandoInfo) return;

    const { gatilho, args } = comandoInfo;
    const modulo = comandos.get('!' + gatilho);
    if (!modulo || !modulo.run) return;

    // Se é álbum, marca como ativo e armazena o comando
    if (ehAlbum) {
      albumQueue.marcarAlbumAtivo(albumId, '!' + gatilho);
    }

    // Resposta a álbum inteiro com !fig
    const quoted = parser.obterQuoted(mensagem.message);
    const contextInfo = parser.extrairContextInfo(mensagem);
    if (
      quoted &&
      quoted.albumMessage &&
      contextInfo.stanzaId
    ) {
      albumQueue.albunsAtivos.add(contextInfo.stanzaId);
      await processarAlbumCompleto({
        albumId: contextInfo.stanzaId,
        sock,
        processarMidia: async ({ msg, comando, sock: s, remetente: rem }) => {
          const moduloComando = comandos.get(comando);
          if (!moduloComando || !moduloComando.run) return;

          const media = parser.obterMediaDireta(msg.message || {});
          if (!media) return;

          const buffer = await baixarMediaQuoted(
            media,
            parser.montarQuotedKey(msg, msg.key)
          );

          const { criarFigurinha, enviarFigurinha } =
            await import('../services/stickerService.js');
          const webp = await criarFigurinha(buffer);
          await enviarFigurinha(s, rem, webp, msg);
          registrarMensagemEnviada(msg.key?.id);
        },
      });
      return;
    }

    // Descobre qual mídia o comando deve processar
    const mediaDireta = parser.obterMediaDireta(mensagem.message);
    const mediaQuoted = parser.temMediaValida(quoted) ? quoted : null;
    const alvoMedia = mediaDireta || mediaQuoted;

    // Monta quotedKey com participant para grupos
    const quotedKey = parser.montarQuotedKey(mensagem, chave);

    // Função de download compatível com Baileys (sempre envelope { key, message })
    async function downloadMedia(mediaObj) {
      if (mediaObj === mediaQuoted && quoted) {
        return baixarMediaQuoted(quoted, quotedKey);
      }
      return baixarMedia(mediaObj, chave, mensagem);
    }

    // Contexto padronizado para os comandos
    const ctx = {
      sock,
      remetente,
      mensagem,
      chave,
      args,
      texto: textoLimpo,
      media: alvoMedia,
      downloadMedia,
      reply: async (conteudo, opcoes = {}) => {
        const resultado = await sock.sendMessage(remetente, conteudo, {
          ...opcoes,
          quoted: mensagem?.key ? mensagem : {},
        });
        registrarMensagemEnviada(resultado?.key?.id);
      },
    };

    try {
      await modulo.run(ctx);
    } catch (erro) {
      console.error(
        `[message-handler] Error executing command !${gatilho}:`,
        erro.message
      );
      try {
        const resultadoErro = await sock.sendMessage(
          remetente,
          { text: 'Ocorreu um erro ao processar seu comando. Tente novamente.' },
          { quoted: mensagem?.key ? mensagem : {} }
        );
        registrarMensagemEnviada(resultadoErro?.key?.id);
      } catch (_) {
        // falha ao avisar o erro; ignora para não derrubar o processo
      }
    }

    // Se é álbum, processa as demais mídias já cacheadas sequencialmente
    if (ehAlbum) {
      await processarAlbumCompleto({
        albumId,
        sock,
        processarMidia: async ({ msg, comando, sock: s, remetente: rem }) => {
          const moduloComando = comandos.get(comando);
          if (!moduloComando || !moduloComando.run) return;

          const media = parser.obterMediaDireta(msg.message || {});
          if (!media) return;

          const buffer = await baixarMedia(
            media,
            msg.key,
            msg
          );

          const { criarFigurinha, enviarFigurinha } =
            await import('../services/stickerService.js');
          const webp = await criarFigurinha(buffer);
          await enviarFigurinha(s, rem, webp, msg);
          registrarMensagemEnviada(msg.key?.id);
        },
      });
    }
  }

  return handler;
}
