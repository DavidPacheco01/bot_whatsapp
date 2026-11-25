# Mila — Bot de WhatsApp Modular

Projeto base para criação de bots de WhatsApp em Node.js (ES Modules), usando
[@whiskeysockets/baileys](https://github.com/WhiskeySockets/Baileys),
[wa-sticker-formatter](https://github.com/AlenVelocity/wa-sticker-formatter) e
[pino](https://github.com/pinojs/pino).

Arquitetura modular: cada comando vive em um arquivo isolado dentro de
`./commands/`, e a lógica está separada em `src/`. Estrutura preparada para
crescer com novos comandos aos poucos.

---

## Estrutura de pastas

```
bot-zap/
├── index.js                 # Ponto de entrada. Carrega comandos e inicia a conexão.
├── package.json             # Dependências e scripts (start, test)
├── .gitignore               # Bloqueia auth_info/ e node_modules/
├── CLAUDE.md                # Este arquivo (contexto para IA)
├── README.md                # Documentação para usuários
├── commands/                # Módulos de comandos (!nome_arquivo)
│   └── fig.js               # Comando !fig / !figurinha / !s / !sticker
├── src/
│   ├── connection.js        # Socket Baileys, pareamento, reconexão
│   ├── utils/
│   │   └── messageParser.js # Funções puras: texto, menções, mídia, álbum, etc.
│   ├── services/
│   │   ├── stickerService.js # Conversão de buffer para WebP (figurinha)
│   │   └── albumQueue.js   # Cache de álbuns com TTL + fila sequencial (delay 1,2s)
│   └── handlers/
│       └── messageHandler.js # Orquestração de messages.upsert, anti-loop, ctx
└── tests/
    └── messageParser.test.js # Testes unitários (node:test)
```

---

## Como rodar

### Pré-requisitos
- Node.js >= 20
- [FFmpeg](https://ffmpeg.org/) instalado no sistema (necessário para GIFs/vídeos virarem figurinhas animadas)

### Instalação
```bash
git clone https://github.com/DavidPacheco01/bot_whatsapp.git
cd bot-zap
npm install
```

### Execução
```bash
npm start
# ou
node index.js
```

### Primeiro uso (pareamento)
1. Informe o número de telefone no formato `DDI + DDD + número` (ex: `5541999999999`).
2. Um código de 8 dígitos será exibido no terminal.
3. No WhatsApp do celular: **Aparelhos conectados > Conectar um aparelho > Conectar com número de telefone** > digite o código.
4. A sessão será salva em `./auth_info/` (não commitar esta pasta).

---

## Comandos disponíveis

| Comando | Aliases | Descrição |
|---------|---------|-----------|
| `!fig` | `!figurinha`, `!s`, `!sticker` | Converte imagem, GIF ou vídeo curto (até 10s) em figurinha WebP |

O comando aceita:
- Mídia enviada junto com a legenda `!fig`.
- Resposta (`quoted`) a uma imagem, GIF ou vídeo já enviado com `!fig`.
- Funciona em conversas privadas, grupos e subgrupos de comunidades.
- Suporta menção ao bot antes do comando: `@numero !fig`.
- Suporta álbuns (várias mídias enviadas de uma vez).

---

## Arquitetura (resumo técnico)

### `index.js`
Ponto de entrada enxuto. Apenas:
1. Carrega comandos dinamicamente de `./commands/`.
2. Verifica se há sessão salva em `./auth_info`.
3. Obtém a versão mais recente do Baileys.
4. Cria o socket via `src/connection.js`.
5. Cria o handler de mensagens via `src/handlers/messageHandler.js`.
6. Inicia o fluxo de pareamento se não houver sessão.

### `src/connection.js`
- `criarSocket(authDir, { versao, callbacks })` — instancia `makeWASocket` com:
  - `version` (obtida via `obterVersaoBaileys()`)
  - `auth` com `makeCacheableSignalKeyStore`
  - `syncFullHistory: false`
  - `markOnlineOnConnect: true`
  - `browser: Browsers.ubuntu('Chrome')`
  - `getMessage: async () => undefined` (retorna `undefined`, não objeto vazio)
  - Logger Pino em nível `error`
- `parearComCodigo(sock, ask)` — fluxo de pareamento por código de 8 dígitos via `readline`.
- `criarHandlerConexao(...)` — gere `connection.update`, reconexão automática (5s) e guarda contra loop infinito quando `DisconnectReason.loggedOut`.

### `src/utils/messageParser.js`
Funções puras (fáceis de testar):
- `obterTexto(mensagem)` — extrai `conversation`, `extendedTextMessage.text`, legendas de imagem/vídeo/documento.
- `normalizarTexto(texto)` — remove menções iniciais `@numero `.
- `obterMediaDireta(mensagem)` — retorna a mensagem se for imagem/vídeo/GIF.
- `obterQuoted(mensagem)` — retorna `quotedMessage`.
- `temMediaValida(mensagem)` — booleano.
- `extrairAlbumId(mensagem)` — lê `messageContextInfo.messageAssociation.parentMessageKey.id`.
- `montarQuotedKey(mensagem, chave)` — monta `{ remoteJid, id, participant }` para grupos.
- `mensagemEhAntiga(mensagem)` — filtra mensagens > 300s.
- `ehMensagemSistema`, `ehMensagemStub`, `ehStatusBroadcast`, `ehMensagemPropria` — filtros.
- `extrairComando(textoLimpo)` — extrai gatilho e args.

### `src/services/stickerService.js`
- `criarFigurinha(buffer, opcoes)` — converte buffer para WebP 512x512.
  - Padrões: `type: StickerTypes.FULL`, `quality: 80`, `pack: 'COMUNIDADE DEV'`, `author: '@davhdpacheco'`.
- `enviarFigurinha(sock, remetente, webp, mensagem)` — envia com `quoted`.

### `src/services/albumQueue.js`
- `albumCache` (`Map`) — armazena mídias de álbuns por `albumId` (TTL 30s).
- `albunsAtivos` (`Set`) — IDs de álbuns onde o comando já foi disparado.
- `adicionarMensagemAlbum(albumId, mensagem)`, `marcarAlbumAtivo(albumId, comando)`, `albumEstaAtivo(albumId)`.
- `processarAlbumCompleto({ albumId, sock, processarMidia })` — processa mídias sequencialmente (máx 15 por lote), com `aguardarDelayEntreEnvios()` de 1,2s entre envios (sem `Promise.all`).

### `src/handlers/messageHandler.js`
- `carregarComandos(commandsDir)` — importa dinamicamente módulos de `./commands/` via `pathToFileURL`.
- `criarMessageHandler({ sock, comandos, ... })` — retorna handler para `messages.upsert`.
  - Filtra: mensagens de sistema, stubs, `status@broadcast`, mensagens antigas, loop (cache de IDs enviados pelo bot).
  - Normaliza texto (remove `@numero`).
  - Detecta álbum via `parentMessageKey.id`.
  - Monta `ctx` padronizado para comandos: `{ sock, remetente, mensagem, chave, args, texto, media, downloadMedia, reply }`.
  - `downloadMedia` sempre passa envelope `{ key, message }` ao `downloadMediaMessage`.
  - `reply` registra ID da mensagem enviada para anti-loop.

### `commands/fig.js`
Exporta `{ nome, aliases, run }`. A função `run(ctx)` recebe o contexto padronizado e:
1. Valida se há mídia.
2. Rejeita vídeos > 10s.
3. Baixa mídia via `ctx.downloadMedia`.
4. Converte via `criarFigurinha`.
5. Envia via `enviarFigurinha`.
6. `try/catch` com mensagem amigável no chat (não derruba o processo).

---

## Como adicionar um novo comando

1. Crie `commands/nome.js` exportando:
   ```js
   export const nome = 'nome';
   export const aliases = ['alias1', 'alias2'];

   export async function run(ctx) {
     // ctx = { sock, remetente, mensagem, chave, args, texto, media, downloadMedia, reply }
   }
   ```
2. O bot carrega automaticamente na inicialização.
3. O gatilho será `!nome` (e `!alias1`, etc.).

---

## Regras de estilo e código

- **ES Modules** (`"type": "module"`).
- **Logs técnicos em inglês**, sem acentos/cedilha (ex: `[MSG]`, `[fig]`, `[message-handler]`).
- Mensagens de erro para o usuário podem estar em português (idioma do WhatsApp alvo).
- Funções puras em `messageParser.js` — sem dependência do socket.
- `downloadMediaMessage` sempre recebe envelope `{ key, message }`.
- Nunca usar `Promise.all` para envio de múltiplas figurinhas (usa fila sequencial com delay).
- `getMessage` retorna `undefined` (permite `sendRetryRequest` do Baileys).
- `auth_info/` nunca deve ser commitado (está no `.gitignore`).

---

## Testes

```bash
npm test
# ou
node --test
```

Testes unitários cobrem `src/utils/messageParser.js` (33 testes). Usam `node:test` e `node:assert`.

---

## Git e versão

- Branch principal: `main`.
- Commit messages em inglês, no formato tradicional (ex: `feat:`, `fix:`, `refactor:`, `docs:`).
- Não commitar `auth_info/`, `node_modules/`, `.env`.

---

## Segurança

- A pasta `./auth_info/` contém credenciais de autenticação do WhatsApp (Signal Protocol). **Nunca commitar.**
- Não hardcodear números de telefone, tokens ou senhas no código.
