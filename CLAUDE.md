# Mila — Bot de WhatsApp Modular

Projeto base para criação de bots de WhatsApp em Node.js (ES Modules), usando
[@whiskeysockets/baileys](https://github.com/WhiskeySockets/Baileys),
[node-webpmux](https://github.com/waxxaxe/node-webpmux) e
[pino](https://github.com/pinojs/pino), com processamento externo via
FFmpeg/FFprobe.

Arquitetura modular: cada comando vive em um arquivo isolado dentro de
`./commands/`, e a lógica está separada em `src/`. Estrutura preparada para
crescer com novos comandos aos poucos.

---

## Estrutura de pastas

```
bot-zap/
├── index.js                 # Ponto de entrada. Inicia health server, comandos, fila e conexão.
├── package.json             # Dependências e scripts (start, test)
├── .gitignore               # Bloqueia auth_info/ e node_modules/
├── CLAUDE.md                # Este arquivo (contexto para IA)
├── README.md                # Documentação para usuários
├── commands/                # Módulos de comandos (!nome_arquivo)
│   ├── fig.js               # Comando !fig / !figurinha / !s / !sticker (alias: !figsom)
│   └── help.js              # Comando !help — lista de comandos
├── src/
│   ├── auth/
│   │   └── authState.js     # Sessão WhatsApp: Redis/Upstash ou ./auth_info (fallback local)
│   ├── config.js            # Variáveis de ambiente, defaults e limites
│   ├── handlers/
│   │   └── messageHandler.js# carregarComandos, criarMessageHandler, unwrapMessage
│   ├── server/
│   │   └── healthServer.js  # Servidor HTTP: /, /health, /debug/last-upsert, /pairing-qr
│   ├── services/
│   │   ├── mediaProcessor.js# FFmpeg/FFprobe: conversão para WebP (estático/animado/som)
│   │   └── taskQueue.js     # Fila sequencial global com atraso entre tarefas
│   ├── state/
│   │   ├── lastUpsert.js    # Último evento messages.upsert em memória
│   │   └── pairingQr.js     # Estado do QR de pareamento
│   ├── utils/
│   │   ├── messageParser.js # Funções puras: texto, menções, mídia, álbum, contexto
│   │   └── tempFile.js      # Diretórios temporários exclusivos com remoção em finally
│   └── whatsapp/
│       ├── connection.js    # makeWASocket, pareamento, reconexão, startConnection
│       └── soundSticker.js  # Figurinha com som (WebP animado + áudio OGG/Opus)
└── tests/
    ├── messageHandler.test.js
    ├── messageParser.test.js
    └── taskQueue.test.js    # Testes unitários (node:test)
```

---

## Como rodar

### Pré-requisitos
- Node.js >= 20
- [FFmpeg](https://ffmpeg.org/) e `ffprobe` instalados no sistema (necessário para conversão de imagem/GIF/vídeo em figurinha WebP)

### Instalação
```bash
git clone https://github.com/DavidPacheco01/bot_whatsapp.git
cd bot-zap
npm install
```

### Execução local
```bash
npm start
# ou
node index.js
```

### Primeira execução e pareamento
1. Configure `PHONE_NUMBER` (DDI + DDD + número, apenas dígitos) no `.env` ou ambiente.
2. Inicie o bot. Se não houver sessão, um código de 8 dígitos será exibido nos logs.
3. No WhatsApp do celular: **Aparelhos conectados > Conectar um aparelho > Conectar com número de telefone** > digite o código.
4. A sessão será persistida no backend configurado (Redis/Upstash por padrão; `./auth_info/` em disco quando `REDIS_URL` não estiver definido). Não commitar `auth_info/`.

---

## Comandos disponíveis

| Comando | Aliases | Descrição |
|---------|---------|-----------|
| `!fig` | `!figurinha`, `!s`, `!sticker`, `!figsom` | Converte imagem/GIF/vídeo em figurinha WebP; `!figsom` gera figurinha com som |

O comando aceita:
- Mídia enviada junto com a legenda `!fig` (ou `!figsom`).
- Resposta (`quoted`) a uma imagem, GIF ou vídeo já enviado com o comando.
- Funciona em conversas privadas, grupos e subgrupos de comunidades.
- Suporta menção ao bot antes do comando: `@numero !fig`.
- Suporta álbuns (várias mídias enviadas de uma vez).
- Limites de envio: imagens até 10 MB, vídeos até 15 MB, duração de até 10 segundos.

O `!help` envia a lista de comandos ao chat.

---

## Arquitetura (resumo técnico)

### `index.js`
Ponto de entrada. Apenas:
1. Inicia o servidor de saúde via `startHealthServer`.
2. Carrega comandos dinamicamente de `./commands/` via `carregarComandos`.
3. Instancia a fila global `TaskQueue`.
4. Inicia a conexão WhatsApp via `startConnection`.
5. Trata `SIGINT`/`SIGTERM` com desligamento ordenado.

### `src/config.js`
Exporta `config` (objeto congelado) com: `phoneNumber`, `whatsappPairingMode` (padrão `'code'`), `pairingQrToken`, `redisUrl`, `redisToken` (aceita também `UPSTASH_REDIS_REST_TOKEN`), `redisPrefix` (padrão `'bot-zap:auth:'`), `packName` (padrão `'COMUNIDADE DEV'`), `authorName` (padrão `'Bot'`), `port` (padrão `7860`), `healthBindAddress`, `healthToken`, `taskDelayMs` (padrão `1200`), `maxBatchSize` (padrão `15`, teto 15), `maxImageBytes` (padrão 10 MB) e `maxVideoBytes` (padrão 15 MB).

### `src/auth/authState.js`
Exporta `createAuthState(config)`. Sem `config.redisUrl`, usa `useMultiFileAuthState('./auth_info')` (backend `file`). Com `REDIS_URL`, usa Redis TCP (`ioredis`) ou Upstash REST (`fetch`), com leasing exclusivo de conexão (`acquireConnectionLease`, TTL 45s) para evitar duas instâncias com a mesma sessão.

### `src/whatsapp/connection.js`
Exporta `startConnection({ config, comandos, fila, onStatusChange })`. Instancia `makeWASocket` com `version` do Baileys mais recente, auth do `createAuthState`, `browser: Browsers.ubuntu('Chrome')`, `syncFullHistory: false`, `markOnlineOnConnect: true`, `getMessage` lendo do cache de mensagens. Pareamento por código de 8 dígitos via `sock.requestPairingCode(phone)` (modo `code`) ou QR (`modo qr`, com `/pairing-qr` e `/debug/pairing-qr.png` no health server). Reconexão automática com backoff exponencial (até 30s) e limpeza de sessão quando `DisconnectReason.loggedOut`.

### `src/server/healthServer.js`
Exporta `startHealthServer({ port, bindAddress, token, pairingQrToken, initialStatus })`. Rotas:
- `GET /` e `GET /health` → `{"status":"ok","uptime":N,"whatsapp":"connected|connecting|disconnected|starting"}` (HTTP 200 independente do WhatsApp).
- `GET /debug/last-upsert` → último evento `messages.upsert` em JSON (`lastUpsertState`).
- `GET /pairing-qr` → página HTML com QR atualizado a cada 4s.
- `GET /debug/pairing-qr.png` → imagem PNG do QR (exige `Authorization: Bearer <pairingQrToken>`).

### `src/handlers/messageHandler.js`
Exporta `unwrapMessage`, `carregarComandos(commandsDir)` e `criarMessageHandler({ sock, comandos, fila, onFallbackMessage, maxLote, botJids, messageCache })`.
- Filtra: mensagens de sistema, stubs, `status@broadcast`, mensagens antigas (> 300s) e loop (cache de IDs enviados pelo bot).
- `unwrapMessage` desembrulha `deviceSentMessage`, `ephemeralMessage`, `viewOnceMessage`, `viewOnceMessageV2`, `viewOnceMessageV2Extension`, `documentWithCaptionMessage`, `editedMessage`.
- Detecta álbuns via `messageContextInfo.messageAssociation.parentMessageKey.id`.
- Rate limit apenas para comandos `!` (30 por minuto por remetente).
- `criarMessageHandler` monta `ctx` padronizado: `{ sock, remetente, mensagem, chave, args, texto, comando, media, metadata, downloadMedia, reply, replySoundSticker }`.
- `downloadMedia` passa envelope `{ key, message }` ao `downloadMediaMessage` e limita bytes.
- `reply` registra ID da mensagem enviada para anti-loop; `replySoundSticker` envia figurinha com som via `createSoundStickerMessage`.
- Hook `onFallbackMessage(ctx)` (padrão no-op) para mensagens sem comando que mencionam ou respondem ao bot.

### `src/services/mediaProcessor.js`
Exporta `processarMidia(buffer, options)`. Usa binários externos `ffprobe` e `ffmpeg` (timeout 25s por execução), filtro 512x512 com `libwebp`, compressão progressiva de qualidade, limite de 40 megapixels de entrada, 10s de duração máxima para animação e áudio. Retorna `{ type: 'static'|'animated'|'sound', media, audio?, seconds? }`. `type: 'sound'` é usado por `!figsom`.

### `src/services/taskQueue.js`
Exporta `TaskQueue` (construtor `{ delayMs = 1200, maxBatchSize = 15 }`) e a instância `taskQueue`. Métodos: `enqueue(task)` (execução sequencial com atraso entre tarefas) e `enqueueBatch(tasks)` (lote de até `maxBatchSize`). Nunca usa `Promise.all` para envios de figurinha.

### `src/utils/messageParser.js`
Funções puras (fáceis de testar, sem dependência do socket):
- `obterTexto(mensagem)`, `normalizarTexto(texto)`, `obterMediaDireta(mensagem)`, `obterQuoted(mensagem)`, `temMediaValida(mensagem)`, `extrairAlbumId(mensagem)`, `montarQuotedKey(mensagem, chave)`, `mensagemEhAntiga(mensagem)`, `ehMensagemSistema`, `ehMensagemStub`, `ehStatusBroadcast`, `ehMensagemPropria`, `extrairComando(textoLimpo)`, `extrairMetadados(message)`, `extrairContextInfo(message)`, `unwrapMessage(message)`.

### `src/utils/tempFile.js`
Exporta `withTempDirectory(prefix, callback)` — cria diretório exclusivo em `os.tmpdir()` e o remove em `finally` (com retentativas).

### `src/services/soundSticker.js` (via `src/whatsapp/soundSticker.js`)
Exporta `createSoundStickerMessage(sock, remoteJid, stickerBuffer, audioBuffer, seconds, quoted)` — monta `StickerMessage` WebP animado com sidecar de áudio OGG/Opus cifrado para transmissão como figurinha com som.

### `commands/fig.js`
Exporta `{ nome: 'fig', aliases: ['figurinha', 's', 'sticker', 'figsom'], run(ctx) }`. Valida mídia e limites, baixa via `ctx.downloadMedia`, converte via `processarMidia` e envia com `ctx.reply({ sticker })` ou `ctx.replySoundSticker` quando `!figsom`.

### `commands/help.js`
Exporta `{ nome: 'help', run(ctx) }`. Responde com a lista de comandos (`!fig`, `!figsom`), duração de até 10s e limites de 10 MB/15 MB.

---

## Como adicionar um novo comando

1. Crie `commands/nome.js` exportando:
   ```js
   export const nome = 'nome';
   export const aliases = ['alias1', 'alias2'];

   export async function run(ctx) {
     // ctx = { sock, remetente, mensagem, chave, args, texto, comando, media, metadata, downloadMedia, reply, replySoundSticker }
   }
   ```
2. O bot carrega automaticamente na inicialização via `carregarComandos('./commands')`.
3. O gatilho será `!nome` (e `!alias1`, etc.).

---

## Regras de estilo e código

- **ES Modules** (`"type": "module"`).
- **Logs técnicos em inglês**, sem acentos/cedilha (ex: `[MSG]`, `[fig]`, `[message-handler]`, `[connection]`, `[auth]`, `[media]`).
- Mensagens de erro para o usuário podem estar em português (idioma do WhatsApp alvo).
- Funções puras em `messageParser.js` — sem dependência do socket.
- `downloadMediaMessage` sempre recebe envelope `{ key, message }`.
- Nunca usar `Promise.all` para envio de múltiplas figurinhas (usa fila sequencial com delay via `TaskQueue`).
- `auth_info/` nunca deve ser commitado (está no `.gitignore`); com `REDIS_URL` as credenciais vivem no Redis/Upstash.

---

## Testes

```bash
npm test
# ou
node --test
```

Testes unitários cobrem `src/utils/messageParser.js`, `src/handlers/messageHandler.js` e `src/services/taskQueue.js`. Usam `node:test` e `node:assert`. Resultado esperado: **22/22 verdes** (confirmar na Fase 3).

---

## Git e versão

- Branch principal: `main`.
- Commit messages em inglês, no formato tradicional (ex: `feat:`, `fix:`, `refactor:`, `docs:`, `test:`).
- Não commitar `auth_info/`, `node_modules/`, `.env`.

---

## Segurança

- A pasta `./auth_info/` contém credenciais de autenticação do WhatsApp (Signal Protocol) quando usada como backend local. **Nunca commitar.**
- Quando `REDIS_URL` está definido, credenciais e chaves Signal ficam no Redis/Upstash; nunca hardcodear `REDIS_URL`, `REDIS_TOKEN`, números de telefone ou senhas no código.
- Não hardcodear números de telefone, tokens ou senhas no código.
