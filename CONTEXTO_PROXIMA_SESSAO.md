# Contexto — Retomada do bot_whatsapp

## Estado atual (2026-11-26)

- **Repo:** https://github.com/DavidPacheco01/bot_whatsapp.git
- **Branch:** main
- **Último commit local e remoto:** `3f661c6 fix: resolve JID @lid definitivamente e melhora log de stubs` (push já feito, `origin/main` está atualizado)
- **Working tree:** limpo (`git status --short` vazio)

## O que já foi feito

1. `unwrapMessage(message)` criada e exportada em `src/handlers/messageHandler.js` — desembrulha `deviceSentMessage`, `ephemeralMessage`, `viewOnceMessage`, `viewOnceMessageV2`.
2. `deviceSentMessage` adicionado aos `WRAPPERS` do parser em `src/utils/messageParser.js`.
3. Loop de `messages.upsert` ignora eventos sem conteúdo (`msgKeys=null`), registra `stubType` (`protocol`, `senderKeyDistribution`, `empty_or_null`) e imprime chaves do conteúdo desembrulhado.
4. Anti-loop (`sentMessageIds`), suporte a JID `@lid` e rate limit apenas para comandos `!` mantidos.
5. 3 testes unitários novos em `tests/messageHandler.test.js` (deviceSentMessage+imageMessage, ephemeralMessage, evento sem message).
6. Endpoint `GET /debug/last-upsert` criado em `src/server/healthServer.js` (retorna `lastUpsertState` em JSON).
7. Arquivo `src/state/lastUpsert.js` criado com estado mutável `lastUpsertState` + setter `setLastUpsert(data)`.
8. `clean_redis.js` criado, rodado (exit 0) e apagado — sessão Redis limpa.
9. `src/whatsapp/connection.js`: `markOnlineOnConnect: false` → `true`; `sock.end()` agora com `Promise.race` de 2s no `stop()`.
10. `src/handlers/messageHandler.js`: `jidUser` agora usa `remoteJidAlt` quando `remoteJid` termina em `@lid`.

## O que falta fazer (ordem)

1. **Deploy no Render:** o commit `3f661c6` já está em `origin/main`. O Render faz deploy automático da branch main. Aguardar 2–3 min no dashboard.render.com, serviço `bot-whatsapp-kuod`.
2. **Pareamento WhatsApp:** nos logs do Render, procurar a linha `PAIRING CODE:` (código de 8 dígitos). No celular do bot (número do próprio WhatsApp vinculado), ir em Dispositivos Conectados > Conectar com número de telefone e digitar o código. Esperar `WhatsApp connected` nos logs.
3. **Teste funcional:** do celular PESSOAL do PO (número do `.env` `PHONE_NUMBER`, NÃO o número do próprio bot), enviar uma imagem com legenda `!fig` para o bot. Verificar se a figurinha volta e se o log mostra `fromMe:false`.
4. **Verificar `/debug/last-upsert`:** acessar `https://bot-whatsapp-kuod.onrender.com/debug/last-upsert` no navegador. Se mostrar `{"empty":true}`, aguardar 30s e recarregar.

## Arquivos-chave

- `src/handlers/messageHandler.js` — handler principal, `unwrapMessage`, `processMessage`, `handler(event)` com log `[upsert:raw]` e `setLastUpsert`.
- `src/utils/messageParser.js` — `unwrapMessage`, `WRAPPERS` (inclui `deviceSentMessage`).
- `src/server/healthServer.js` — servidor HTTP com rotas `/`, `/health` e `/debug/last-upsert`.
- `src/state/lastUpsert.js` — estado em memória do último evento upsert.
- `src/whatsapp/connection.js` — `makeWASocket`, `criarMessageHandler`, `sock.ev.on('messages.upsert', activeHandler)` na linha ~161.
- `src/config.js` — `listEnv('AUTHORIZED_NUMBERS')`, `process.env.PHONE_NUMBER`, etc.
- `tests/messageHandler.test.js` — 22 testes, todos passando (`npm test`).

## Problemas conhecidos / notas

- Sessão Redis pode estar corrompida (`Bad MAC`) se o bot reiniciou com sessão antiga. Se der erro de descriptografia, rodar novamente um `clean_redis.js` (criar, rodar `node clean_redis.js`, apagar) e re-parear.
- Não enviar `!fig` do WhatsApp do próprio bot para ele mesmo (fromMe:true) — Baileys entrega como stub vazio (`msgKeys: null`).
- O número real do usuário chega em `remoteJidAlt` quando `remoteJid` termina em `@lid`. O código já trata isso.

## Comandos úteis

- `cd "/home/davidpacheco/Área de trabalho/bot_whatsapp"`
- `npm test` — roda os 22 testes
- `git status --short` — verifica estado do working tree
- `git log --oneline -3` — últimos commits
- `git push origin main` — publica alterações (Render faz deploy automático)
