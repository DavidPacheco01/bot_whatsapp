---
title: Bot WhatsApp Comunidade Dev
emoji: 🤖
colorFrom: purple
colorTo: indigo
sdk: docker
app_port: 7860
pinned: false
---
# Bot WhatsApp — Comunidade Dev

Bot modular em Node.js 20 e Baileys, com processamento externo via FFmpeg/FFprobe. Não usa `sharp`, `jimp`, `wa-sticker-formatter` nem framework HTTP. O processo Node usa heap máximo de 256 MB e uma fila global de concorrência 1.

## Comandos

| Comando | Aliases | Função |
|---|---|---|
| `!fig` | `!figurinha`, `!s`, `!sticker` | Cria figurinha estática ou animada de imagem, GIF ou vídeo (sem som). |
| `!figsom` | (alias de `!fig`) | Cria figurinha animada com áudio de até 10 segundos (WebP + OGG/Opus). |
| `!help` | — | Envia a lista de comandos disponíveis ao chat. |
| Mila (persona) | menção ao bot, resposta ao bot | Responde conversacionalmente via Groq quando mencionada ou respondida. Sem `GROQ_API_KEY`, fica silenciosa (não envia respostas da IA). |

A ativação da persona por menção (`@MILA BOT oi`) está **funcionando em produção** após correção de normalização de JIDs (commit `6cd22ce`). No entanto, a chamada à API Groq está retornando erro HTTP (`LLM_HTTP_ERROR`), impedindo a resposta da IA. O commit `5e93812` adicionou log do código de status HTTP exato para diagnóstico. A persona está parcialmente operacional: detecta menções, mas não consegue gerar respostas devido ao erro da API.

A mídia pode vir com a legenda, em uma resposta ou em um álbum. Álbuns são deduplicados, limitados a 15 itens e processados sequencialmente com intervalo de 1,2 s. Vídeos são cortados em até 10 s.

Para `!figsom`, o áudio é extraído do vídeo (ou enviado como áudio) e empacotado como uma figurinha WebP animada com sidecar OGG/Opus cifrado via `StickerMessage`. A reprodução como figurinha com som depende do cliente WhatsApp.

## Arquitetura

- `index.js`: inicia healthcheck, comandos, fila e conexão; trata `SIGINT`/`SIGTERM`.
- `src/server/healthServer.js`: `GET /`, `GET /health`, `GET /debug/last-upsert`, `GET /pairing-qr` e `GET /debug/pairing-qr.png` em `0.0.0.0:7860`.
- `src/auth/authState.js`: Redis TCP/Upstash REST quando `REDIS_URL` existe; caso contrário, `./auth_info`.
- `src/whatsapp/connection.js`: pareamento por código ou QR, reconexão exponencial e preservação da sessão no status 515.
- `src/handlers/messageHandler.js`: filtros, metadados, anti-loop, álbuns, comandos e hook `onFallbackMessage`.
- `src/services/mediaProcessor.js`: FFmpeg com argumentos sem shell, timeout de 25 s, limites de mídia e compressão progressiva.
- `src/services/taskQueue.js`: fila sequencial global e limite de lote.
- `src/utils/tempFile.js`: diretórios exclusivos em `os.tmpdir()` e remoção em `finally`.
- `commands/fig.js`: comando isolado (`!fig` / `!figsom`), carregado dinamicamente.
- `commands/help.js`: comando `!help`, carregado dinamicamente.
- `src/whatsapp/soundSticker.js`: monta figurinha com som (WebP animado + áudio OGG/Opus).

`GET /health` responde rapidamente com JSON neste formato:

```json
{"status":"ok","uptime":123,"whatsapp":"connected"}
```

`whatsapp` pode ser `starting`, `connecting`, `connected` ou `disconnected`; o healthcheck não depende da conexão do WhatsApp para retornar HTTP 200.

## Variáveis

| Variável | Obrigatória | Padrão/observação |
|---|---|---|
| `PHONE_NUMBER` | Só no primeiro pareamento | DDI + DDD + número, somente dígitos |
| `REDIS_URL` | Não | `rediss://...` ou URL HTTPS do Upstash REST; vazio usa disco local |
| `REDIS_TOKEN` | Com Upstash REST | Token REST; também aceita `UPSTASH_REDIS_REST_TOKEN` |
| `REDIS_PREFIX` | Não | `bot-zap:auth:`; use outro prefixo ao compartilhar o banco |
| `PACK_NAME` | Não | `COMUNIDADE DEV` |
| `AUTHOR_NAME` | Não | `Bot` |
| `PORT` | Não | `7860` |
| `TASK_DELAY_MS` | Não | `1200` |
| `MAX_BATCH_SIZE` | Não | `15`, teto máximo 15 |
| `MAX_IMAGE_MB` | Não | `10` |
| `MAX_VIDEO_MB` | Não | `15` |
| `GROQ_API_KEY` | Não | Chave da API Groq para a persona Mila. Sem ela, a persona fica silenciosa (não envia respostas da IA). |
| `GROQ_MODEL` | Não | `openai/gpt-oss-120b` |
| `GROQ_FALLBACK_MODEL` | Não | `llama-3.1-8b-instant` |
| `PERSONA_HISTORY_MAX_MESSAGES` | Não | `12` |
| `PERSONA_HISTORY_TTL_SECONDS` | Não | `21600` (6 horas) |
| `PERSONA_RATE_LIMIT_MS` | Não | `8000` (cooldown entre respostas por remetente) |

Nunca commite `.env`, `auth_info/`, URLs com senha ou tokens. Nunca cadastre `GROQ_API_KEY` real em variáveis expostas do repositório.

## Teste e pareamento local gravando no Upstash

Pré-requisitos: Node.js 20+, FFmpeg e FFprobe no `PATH`, e um banco Upstash.

1. Copie `.env.example` para `.env`.
2. Para **Upstash TCP**, configure `REDIS_URL=rediss://default:SENHA@HOST:PORTA` e deixe `REDIS_TOKEN` vazio. Para **Upstash REST**, configure `REDIS_URL=https://HOST.upstash.io` e `REDIS_TOKEN=SEU_TOKEN_REST`.
3. Configure `PHONE_NUMBER` com DDI/DDD/número, sem `+`, espaços ou pontuação.
4. Execute:

   ```bash
   npm ci
   npm test
   npm start
   ```

5. No primeiro start, um código de pareamento aparecerá no terminal. No celular, abra **WhatsApp > Aparelhos conectados > Conectar aparelho > Conectar com número de telefone** e digite esse código no celular. Não é necessário digitá-lo de volta no terminal.
6. Aguarde `WhatsApp connected`. O status 515 após o pareamento é esperado; a sessão é preservada e a reconexão ocorre automaticamente. As credenciais ficam no Redis, não em `auth_info/`.
7. Teste `curl http://localhost:7860/health` e envie `!fig` em uma mídia. Depois use `Ctrl+C` para validar o desligamento ordenado.

## Deploy no Render

O deploy principal é no **Render**, com build automático a cada push em `main`.

1. Crie um serviço **Web Service** no Render conectando o repositório `bot_whatsapp`.
2. O `Dockerfile` (Node 20 Alpine) instala FFmpeg, expõe a porta 7860 e roda com heap máximo de 256 MB. Não configure `PORT` manualmente; o padrão é `7860`.
3. Em **Environment Variables**, cadastre:
   - `REDIS_URL`: URL TCP com senha ou URL REST do Upstash;
   - `REDIS_TOKEN`: somente para Upstash REST (também aceita `UPSTASH_REDIS_REST_TOKEN`);
   - `PHONE_NUMBER`: DDI + DDD + número, apenas dígitos, para o primeiro pareamento.
4. Variáveis opcionais (com os padrões em `src/config.js`): `PACK_NAME`, `AUTHOR_NAME`, `REDIS_PREFIX`, `TASK_DELAY_MS`, `MAX_BATCH_SIZE`, `MAX_IMAGE_MB`, `MAX_VIDEO_MB`, `GROQ_API_KEY`, `GROQ_MODEL`, `GROQ_FALLBACK_MODEL`, `PERSONA_HISTORY_MAX_MESSAGES`, `PERSONA_HISTORY_TTL_SECONDS`, `PERSONA_RATE_LIMIT_MS`.
5. Não cadastre `.env`, `auth_info/` nem tokens no repositório.
6. Aguarde o build e confirme `https://SEU-SERVICO.onrender.com/health` → `{"status":"ok","whatsapp":"..."}`.

O primeiro start exibe o `PAIRING CODE:` nos logs do Render. No celular do bot, abra **WhatsApp > Aparelhos conectados > Conectar um aparelho > Conectar com número de telefone** e digite o código. Aguarde `WhatsApp connected`. Sem `REDIS_URL`, a sessão se perde a cada reinício do disco efêmero do Render.

## Alternativa: Hugging Face (legado)

O frontmatter YAML no início deste README declara `sdk: docker` e `app_port: 7860`, mantido como referência histórica para deploys em Hugging Face Docker Spaces.

## Novos comandos e persona

Crie `commands/nome.js` exportando `nome`, `aliases` e `run(ctx)`. O carregamento é automático.

A persona Mila está integrada via `src/handlers/personaHandler.js` e registrada em `index.js` pelo hook `onFallbackMessage`, chamado para mensagens sem comando que mencionam o bot ou respondem a ele. Sem `GROQ_API_KEY`, a persona fica silenciosa (apenas emite um aviso técnico nos logs). A ativação por menção está sob investigação em produção.
