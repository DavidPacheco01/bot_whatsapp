# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Overview

Mila — modular WhatsApp bot in Node.js (ES Modules, `"type": "module"`) using [@whiskeysockets/baileys](https://github.com/WhiskeySockets/Baileys), FFmpeg/FFprobe for WebP sticker conversion, [pino](https://github.com/pinojs/pino) for logs, and [node-webpmux](https://github.com/waxxaxe/node-webpmux) for WebP EXIF. Deploy target is Render (Node 20 Alpine, 256 MB heap, port 7860) via Docker. User-facing documentation is in `README.md` (Portuguese); this file is for Claude Code.

## Commands

Prerequisites: Node.js >= 20 and `ffmpeg` + `ffprobe` on `PATH`.

- `npm start` — `node --max-old-space-size=256 index.js`. Starts the health server, loads commands, creates the task queue, registers the persona fallback handler, and starts the WhatsApp connection.
- `npm test` / `node --test` — unit suite under `tests/` using `node:test` + `node:assert`; expected **62/62**, no real network (fetch/Baileys are faked).
- `node --test tests/<file>.test.js` — run a single test file.
- No lint script is configured.

## Environment variables

`src/config.js` reads `.env` directly (no dotenv package) and exports a frozen `config`. `.env` and `.env.*` (except `.env.example`) are gitignored.

| Variable | Default | Notes |
|---|---|---|
| `PHONE_NUMBER` | — | DDI + DDD + number, digits only; required for first pairing. Prompted interactively in a TTY, hard error otherwise. |
| `REDIS_URL` | — | Redis TCP (`rediss://...`) or Upstash REST (`https://...`). Empty → `./auth_info` file backend. |
| `REDIS_TOKEN` / `UPSTASH_REDIS_REST_TOKEN` | — | Required for Upstash REST. |
| `REDIS_PREFIX` | `bot-zap:auth:` | Key prefix for session storage; change when sharing a database. |
| `PORT` | `7860` | Health server port. |
| `HEALTH_BIND_ADDRESS` | `0.0.0.0` | Health server bind address. |
| `HEALTH_TOKEN` | — | Optional Bearer token for `GET /` and `GET /health`. |
| `PAIRING_QR_TOKEN` | — | Protects `GET /debug/pairing-qr.png`; also passed as URL fragment to `/pairing-qr`. |
| `WHATSAPP_PAIRING_MODE` | `code` | `code` (8-digit pairing code in logs) or `qr` (QR via `/pairing-qr`). |
| `PACK_NAME` | `COMUNIDADE DEV` | Sticker pack EXIF name. |
| `AUTHOR_NAME` | `Bot` | Sticker pack EXIF author. |
| `TASK_DELAY_MS` | `1200` | Delay between sequential queue tasks. |
| `MAX_BATCH_SIZE` | `15` | Album batch cap (hard ceiling 15). |
| `MAX_IMAGE_MB` / `MAX_VIDEO_MB` | `10` / `15` | Media download limits (cap 25 each). |
| `GROQ_API_KEY` | — | Persona Mila; silent without it. Never log it. |
| `GROQ_MODEL` | `llama-3.3-70b-versatile` | Primary Groq model. |
| `GROQ_FALLBACK_MODEL` | `llama-3.1-8b-instant` | Fallback after primary 429s. |
| `PERSONA_HISTORY_MAX_MESSAGES` | `12` | History window per chat. |
| `PERSONA_HISTORY_TTL_SECONDS` | `21600` | History TTL (6h). |
| `PERSONA_RATE_LIMIT_MS` | `8000` | Per-sender persona cooldown. |
| `BAILEYS_LOG_LEVEL` | `warn` | Baileys/pino level. |

Never hardcode `REDIS_URL`, tokens, phone numbers, or passwords. `auth_info/` (Signal credentials when using the file backend) is gitignored and must never be committed.

## Architecture (big picture)

**Entry and startup — `index.js`**
1. `startHealthServer(...)` — HTTP server on `PORT`.
2. `carregarComandos('./commands')` — dynamically imports every `commands/*.js` and indexes commands by `!<nome>` and aliases.
3. `new TaskQueue({ delayMs, maxBatchSize })` — global sequential queue.
4. `setFallbackMessageHandler(criarPersonaHandler(...))` — registers the Mila persona fallback **before** `startConnection`.
5. `startConnection({ config, comandos, fila, onStatusChange })` — Baileys socket.
6. `SIGINT`/`SIGTERM` → orderly shutdown (stop socket, close health server, 10 s force-exit fallback).

**Message flow — `src/handlers/messageHandler.js` + `src/utils/messageParser.js`**
Baileys emits `messages.upsert` to the handler from `criarMessageHandler`. For each message:
- `unwrapMessage` peels wrappers (`deviceSentMessage`, `ephemeralMessage`, `viewOnce*`, `documentWithCaptionMessage`, `editedMessage`).
- Filters drop system messages, stubs, `status@broadcast`, messages older than 300 s, and echoes of the bot's own sent message IDs (60 s TTL anti-loop).
- `extrairComando` detects `!trigger`. Commands are rate-limited at 30/min per sender (numeric user part of the JID), media is validated against `maxImageBytes`/`maxVideoBytes` and downloaded bounded via `downloadMediaMessage` **always with envelope `{ key, message }`**, then enqueued on `fila` (sequential, never `Promise.all` for stickers). Albums are detected via `messageContextInfo.messageAssociation.parentMessageKey.id`, debounced 1200 ms, and flushed in batches of up to `maxBatchSize` via `fila.enqueueBatch`.
- Non-command messages that mention or reply to the bot call `onFallbackMessage(ctx)` (the persona hook, default no-op).
- `ctx` shape: `{ sock, remetente, mensagem, chave, args, texto, comando, media, metadata, downloadMedia(maxBytes), reply(content, options), replySoundSticker(sticker, audio, seconds) }`.
- `botJids` (mention/reply targets) is filled from `sock.user?.id` and `sock.user?.lid` when `connection.update` reaches `connection === 'open'`, and passed by reference to the handler.

`messageParser.js` holds pure, socket-free functions: `obterTexto`, `normalizarTexto` (strips leading `@mentions`), `obterMediaDireta`, `temMediaValida`, `obterQuoted`, `extrairAlbumId`, `montarQuotedKey`, `extrairComando`, `extrairMetadados`, `extrairContextInfo`, `unwrapMessage`, `mensagemEhAntiga`, `ehMensagemSistema`, `ehMensagemStub`, `ehStatusBroadcast`, `ehMensagemPropria`.

**Commands — `commands/*.js`**
Each file exports `nome`, `aliases`, and `run(ctx)`; loading is automatic at startup.
- `commands/fig.js` — `!fig` / `!figurinha` / `!s` / `!sticker` / `!figsom`: converts image/GIF/video to WebP sticker via `processarMidia`; `!figsom` produces an animated sound sticker through `ctx.replySoundSticker`. Limits: images 10 MB, videos 15 MB, 10 s max.
- `commands/help.js` — `!help`: lists commands and limits.

To add a command, create `commands/nome.js` exporting `nome`, `aliases`, `run(ctx)`; the trigger is `!nome` (plus aliases).

**Media pipeline — `src/services/mediaProcessor.js` + `src/whatsapp/soundSticker.js`**
`processarMidia(buffer, options)` runs `ffprobe`/`ffmpeg` via `spawn` (shell: false, 25 s timeout, capped stdout/stderr): 512×512 `libwebp` RGBA, static ≤ 900 KB (quality ladder 80/60/40), animated ≤ 480 KB (fps ladder, 384×384 fallback), 40 MP input cap, 10 s max duration, EXIF injected via node-webpmux. Returns `{ type: 'static'|'animated'|'sound', media, audio?, seconds? }`. `createSoundStickerMessage` builds the WhatsApp sound-sticker structure: uploads sticker + OGG/Opus audio, derives media keys, AES-256-CBC encrypts the audio, attaches HMAC streaming sidecar chunks, and patches `proto.Message.encode` to carry the wrapper.

**Session and auth — `src/auth/authState.js` + `src/whatsapp/connection.js`**
Without `REDIS_URL`: `useMultiFileAuthState('./auth_info')` (file backend). With `REDIS_URL`: Redis TCP (`ioredis`) or Upstash REST (`fetch`), with an exclusive connection lease (`SET ... NX PX 45s`, renewed every 15 s) so two instances can't share one session. `connection.js` creates `makeWASocket` (latest Baileys version, `browser: Browsers.ubuntu('Chrome')`, `syncFullHistory: false`, `markOnlineOnConnect: true`, `getMessage` from a 500-entry/30 min message cache), pairs by code (`sock.requestPairingCode(phone)`, logs an 8-digit code) or QR (`/pairing-qr` HTML refreshed every 4 s, `/debug/pairing-qr.png` Bearer-protected), reconnects with exponential backoff up to 30 s, and clears the session on `DisconnectReason.loggedOut`. Status 515 (`restartRequired`) after pairing is expected; the session is preserved.

**Health server — `src/server/healthServer.js`**
`GET /` and `GET /health` → `{"status":"ok","uptime":N,"whatsapp":"starting|connecting|connected|disconnected"}` — HTTP 200 regardless of WhatsApp state. `GET /debug/last-upsert` → last `messages.upsert` summary. `GET /pairing-qr` → pairing page. `GET /debug/pairing-qr.png` → requires `Authorization: Bearer <pairingQrToken>`.

**Persona Mila — `src/persona.js`, `src/services/llm.js`, `src/services/memory.js`, `src/handlers/personaHandler.js`**
`onFallbackMessage(ctx)` (registered via the fallback hook): silent without `GROQ_API_KEY` (one-time `[persona]` warning), per-sender cooldown via pure `podeResponder`, chat history from `memory.js` (Redis or local LRU with TTL, dirty flags, revisions, tombstones, serialized per-chat writes), lazy Groq client, `generate({ systemPrompt, history, userMessage })`, then `ctx.reply({ text })` and only afterwards persists user + assistant messages. Errors log a reason code, never message content. `llm.js`: Groq chat completions, 18 s timeout, `buildChatPayload`/`truncateHistory` with a 3500-token budget adjusted to observed rate-limit headers; after 2 consecutive primary 429s within 60 s it switches to the fallback model for 5 responses.

**Task queue — `src/services/taskQueue.js`**
Sequential chain: each task waits for `delayMs` after the previous one finished; `enqueueBatch` slices to `maxBatchSize` and runs sequentially too. Never `Promise.all` for sticker sends.

## Pairing (first run)

1. Set `PHONE_NUMBER` (digits only) in `.env` or environment.
2. Start the bot. Without an existing session, the logs show `PAIRING CODE: <8 digits>` (mode `code`) or a QR code (mode `qr`, via `/pairing-qr`).
3. On the phone: WhatsApp > Linked devices > Link a device > Link with phone number, enter the code (or scan the QR).
4. Session persists to the configured backend (Redis/Upstash, or `./auth_info/` locally when `REDIS_URL` is unset). On Render's ephemeral disk, `REDIS_URL` is required to keep the session across restarts.

## Active investigation: Mila mention activation (do not fix speculatively)

In production, a real mention like `@MILA BOT oi` produces no response and no `[persona]` log. The failure is **before** `onFallbackMessage`, in mention detection: `src/handlers/messageHandler.js:354-355` compares `contextInfo.mentionedJid` entries **raw** against `botJids` (filled from `sock.user?.id` / `sock.user?.lid`). Main unconfirmed hypothesis: Baileys delivers `mentionedJid` with a device suffix (`number:34@s.whatsapp.net`) or `@lid` domain while `botJids` holds `number@s.whatsapp.net` / `number@lid`. Note `messageHandler.js:302-330` already normalizes `remoteJid`/`remoteJidAlt` for `@lid` targeting, but the mention comparison itself is still raw.

**Do not** apply speculative JID normalization, LID↔phone mapping, or changes outside the detection logic without evidence. Allowed files for a fix: `src/handlers/messageHandler.js` (detection only), `src/utils/messageParser.js` (pure comparison helper only), `tests/messageHandler.test.js`. Do not touch `index.js`, `src/handlers/personaHandler.js`, `src/persona.js`, `src/services/llm.js`, `src/services/memory.js`, `src/config.js`, `src/whatsapp/connection.js`, `src/auth/authState.js`, `commands/`, `Dockerfile`, or `package.json` without explicit authorization. Safe rollout: first verify activation **without** `GROQ_API_KEY` (the existing one-time warning proves detection), then enable the key.

Do not run `npm start`, do not `git push`, and never configure a real `GROQ_API_KEY` in this environment.

## Code rules

- ES Modules; `index.js` uses static imports.
- Technical logs in English, no accents/cedilha (e.g. `[msg]`, `[command]`, `[sticker]`, `[media]`, `[auth]`, `[connection]`, `[persona]`, `[health]`). User-facing error messages may be Portuguese.
- `downloadMediaMessage` always receives `{ key, message }`.
- Pure functions go in `messageParser.js`, socket-free.
- Never `Promise.all` for sticker/message sends; use `TaskQueue` sequentially.
- Never log `GROQ_API_KEY`, credentials, or full message content.
- Commit messages in English, conventional format (`feat:`, `fix:`, `refactor:`, `docs:`, `test:`), branch `main`. Never commit `auth_info/`, `node_modules/`, `.env`.

## Notes for this repository

The previous Portuguese `CLAUDE.md` is superseded by this file; equivalent user-facing docs remain in `README.md`. Repo-level `.claude/settings.local.json` exists with a narrow permission allowlist (`Bash(rtk ls *)`). The `CONTEXTO_PROXIMA_SESSAO.md` and `PROMPT_CONTINUAR_SESSAO.md` files track the in-progress Mila mention investigation referenced above.