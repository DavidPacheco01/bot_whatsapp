# Contexto — Retomada do bot_whatsapp

## Estado atual (2026-11-27)

- **Repo:** https://github.com/DavidPacheco01/bot_whatsapp.git
- **Branch:** main
- **Último commit local:** `68c0b61 Skip full frame scan for video inputs` (push ainda pendente para `origin/main`)
- **Working tree:** modificado apenas em `tests/messageHandler.test.js` (+1 linha `ev: { on: () => {} }` no mock do socket, ainda não commitado)

## O que já foi feito (esta sessão)

1. Fase 0: verificação de estado do git e coleta de fatos nos arquivos-fonte (`src/config.js`, `src/server/healthServer.js`, `src/whatsapp/connection.js`, `src/auth/authState.js`, `src/services/taskQueue.js`, `src/services/mediaProcessor.js`, `src/utils/tempFile.js`, `src/handlers/messageHandler.js`, `commands/fig.js`, `commands/help.js`, `index.js`, `package.json`, `Dockerfile`).
2. Fase 1: plano de atualização dos 3 docs (`CLAUDE.md`, `README.md`, `CONTEXTO_PROXIMA_SESSAO.md`).
3. Fase 2: reescrita de `CLAUDE.md` refletindo a arquitetura real (Redis/Upstash, `taskQueue`, `mediaProcessor`, `healthServer`, `soundSticker`, `authState`, `whatsapp/connection`, `!figsom` como alias de `!fig`, `!help`).
4. Fase 2: `README.md` — tabela de comandos com `!help` e `!figsom`, corte de vídeo corrigido para 10 s, fluxo WebP + OGG/Opus no lugar do MP4 obsoleto, seção "Deploy no Render" como principal, Hugging Face renomeado para "Alternativa: Hugging Face (legado)".
5. Fase 2: `CONTEXTO_PROXIMA_SESSAO.md` — snapshot atualizado (esta sessão).

## O que falta fazer (ordem)

1. Fase 3: verificação pré-commit (`git status`, `git diff --stat`, validação de markdown, grep de segredos, runtime intocado, `npm test` → 22/22).
2. Fase 4: commitar `tests/messageHandler.test.js` (prefixo `test:`) e os 3 docs (prefixo `docs:`).
3. Fase 5: gate de push — todas as 7 condições verdadeiras.
4. Fase 6: `git push origin main` (único push). Render faz deploy automático. Smoke test pós-deploy é feito pelo humano (`/health`, `!help`, `!fig`, `!figsom`).

## Arquivos-chave

- `index.js` — bootstrap: `startHealthServer` → `carregarComandos` → `new TaskQueue` → `startConnection`.
- `src/config.js` — env, defaults (`PORT=7860`, `TASK_DELAY_MS=1200`, `MAX_BATCH_SIZE=15`, `MAX_IMAGE_MB=10`, `MAX_VIDEO_MB=15`), sem `AUTHORIZED_NUMBERS`.
- `src/whatsapp/connection.js` — `startConnection`, `makeWASocket`, pareamento por código/QR, reconexão exponencial.
- `src/auth/authState.js` — `createAuthState`; Redis/Upstash ou `./auth_info` fallback local.
- `src/server/healthServer.js` — rotas `/`, `/health`, `/debug/last-upsert`, `/pairing-qr`, `/debug/pairing-qr.png`.
- `src/handlers/messageHandler.js` — `carregarComandos`, `criarMessageHandler`, `unwrapMessage`, hook `onFallbackMessage`.
- `src/services/mediaProcessor.js` — `processarMidia`, FFmpeg/FFprobe, timeout 25 s.
- `src/services/taskQueue.js` — `TaskQueue`, fila sequencial, lote de até 15.
- `src/utils/messageParser.js` — funções puras (`obterTexto`, `extrairComando`, `extrairAlbumId`, etc.).
- `src/utils/tempFile.js` — `withTempDirectory`.
- `src/whatsapp/soundSticker.js` — `createSoundStickerMessage` (WebP animado + OGG/Opus).
- `commands/fig.js` — `nome='fig'`, `aliases=['figurinha','s','sticker','figsom']`, `run(ctx)`.
- `commands/help.js` — `nome='help'`, `run(ctx)`.
- `tests/messageHandler.test.js`, `tests/messageParser.test.js`, `tests/taskQueue.test.js`.

## Problemas conhecidos / notas

- Sessão Redis/Upstash pode estar corrompida (`Bad MAC`) se o bot reiniciou com sessão antiga. Se der erro de descriptografia, re-parear via `PHONE_NUMBER` no Render.
- Não enviar `!fig` do WhatsApp do próprio bot para ele mesmo (fromMe:true) — Baileys entrega como stub vazio.
- O número real do usuário chega em `remoteJidAlt` quando `remoteJid` termina em `@lid`. O código já trata isso.
- Sessão em Upstash — re-pareamento pode ser necessário se a sessão corromper durante restart.

## Comandos úteis

- `cd "/home/davidpacheco/Área de trabalho/bot_whatsapp"`
- `npm test` — roda os testes (esperado 22/22)
- `git status --short` — verifica estado do working tree
- `git log --oneline -3` — últimos commits
- `git push origin main` — publica alterações (Render faz deploy automático)
