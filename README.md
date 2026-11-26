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
| `!fig` | `!figurinha`, `!s`, `!sticker`, `!figsom` | Cria figurinha estática ou animada de imagem, GIF ou vídeo |

A mídia pode vir com a legenda, em uma resposta ou em um álbum. Álbuns são deduplicados, limitados a 15 itens e processados sequencialmente com intervalo de 1,2 s. Vídeos são cortados em até 6 s.

Para vídeo com áudio, o bot tenta um `StickerMessage` MP4 experimental. Se a codificação ou o envio falhar, envia uma figurinha WebP animada e o áudio OGG/Opus separadamente. A versão instalada do Baileys não declara um campo específico de áudio em `StickerMessage`; portanto, a reprodução do MP4 como figurinha depende do cliente WhatsApp.

## Arquitetura

- `index.js`: inicia healthcheck, comandos, fila e conexão; trata `SIGINT`/`SIGTERM`.
- `src/server/healthServer.js`: `GET /` e `GET /health` em `0.0.0.0:7860`.
- `src/auth/authState.js`: Redis TCP/Upstash REST quando `REDIS_URL` existe; caso contrário, `./auth_info`.
- `src/whatsapp/connection.js`: pareamento por código, reconexão exponencial e preservação da sessão no status 515.
- `src/handlers/messageHandler.js`: filtros, metadados, anti-loop, álbuns, comandos e hook `onFallbackMessage`.
- `src/services/mediaProcessor.js`: FFmpeg com argumentos sem shell, timeout de 25 s, limites de mídia e compressão progressiva.
- `src/services/taskQueue.js`: fila sequencial global e limite de lote.
- `src/utils/tempFile.js`: diretórios exclusivos em `os.tmpdir()` e remoção em `finally`.
- `commands/fig.js`: comando isolado, carregado dinamicamente.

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

Nunca commite `.env`, `auth_info/`, URLs com senha ou tokens.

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

## Deploy no Hugging Face Docker Spaces

1. Crie um Space do tipo **Docker**. O frontmatter YAML no início deste README declara `sdk: docker` e `app_port: 7860`.
2. Envie o código ao repositório do Space, sem `.env` nem `auth_info/`.
3. Em **Settings > Variables and secrets**, cadastre como **Secrets**:
   - `REDIS_URL`: URL TCP com senha ou URL REST;
   - `REDIS_TOKEN`: somente para REST;
   - `PHONE_NUMBER`: recomendado para permitir um novo pareamento; pode ser removido depois que a sessão estiver registrada.
4. Cadastre como variáveis não sensíveis, se quiser valores diferentes dos padrões: `PACK_NAME`, `AUTHOR_NAME`, `REDIS_PREFIX`, `TASK_DELAY_MS`, `MAX_BATCH_SIZE`, `MAX_IMAGE_MB` e `MAX_VIDEO_MB`. Não configure `PORT`, pois o padrão já é `7860`.
5. Aguarde o build e confirme `https://SEU-USUARIO-NOME-DO-SPACE.hf.space/health`.

O container instala FFmpeg como root e depois roda como `user` UID 1000 em `/home/user/app`. Sem `REDIS_URL`, a sessão se perde quando o disco efêmero é recriado; Redis é obrigatório para persistência no Space.

### Ping HTTP para Space privado

No Cron-job.org, crie um job de 5 em 5 minutos:

- **URL:** `https://SEU-USUARIO-NOME-DO-SPACE.hf.space/health`
- **Método:** `GET`
- **Header:** `Authorization: Bearer <HF_TOKEN>`
- **Token:** um token Hugging Face de **leitura**, com acesso apenas ao necessário. Guarde-o somente no cabeçalho protegido do Cron-job.org; não o cadastre no código nem nas variáveis do bot.
- **Sucesso esperado:** HTTP 200 e JSON com `"status":"ok"`.

O ping reduz inatividade, mas não é garantia contratual de disponibilidade 24/7 nem substitui os limites e políticas do plano gratuito do Hugging Face.

## Novos comandos e persona futura

Crie `commands/nome.js` exportando `nome`, `aliases` e `run(ctx)`. O carregamento é automático. Para uma futura persona, injete `onFallbackMessage(ctx)` em `criarMessageHandler`; hoje o hook é um no-op e só é chamado para mensagens sem comando que mencionam o bot ou respondem a ele.
