# Contexto — Retomada do bot_whatsapp

## Estado atual (2026-11-29)

- **Repo:** https://github.com/DavidPacheco01/bot_whatsapp.git
- **Branch:** main
- **Testes:** `npm test` confirmado em **69/69**, sem falhas ou cancelamentos.
- **Deploy:** produção no Render (`https://bot-whatsapp-kuod.onrender.com`), WhatsApp conectado.

Últimos commits (`git log --oneline -6`):

```text
5e93812 chore: log exact Groq HTTP status in persona fallback errors
6cd22ce fix: normalize device-suffix JIDs in Mila mention detection
b0d14a3 refactor: use static import for persona handler in index.js
c15136a feat: wire Mila persona handler into onFallbackMessage (GROQ_API_KEY gated)
7850019 test: add memory service tests for persona history persistence
a40e5fc docs: record current state (57 tests, memory.js tested, Mila not wired)
```

## O que já existe e está testado

- **Fallback dinâmico:** `setFallbackMessageHandler` mantém um registro mutável de módulo, consultado a cada mensagem elegível e preservado nas reconexões do Baileys. Cobertura: 3 testes em `tests/messageHandler.test.js`.
- **Configuração:** `src/config.js` contém as variáveis `GROQ_API_KEY`, `GROQ_MODEL`, `GROQ_FALLBACK_MODEL`, `PERSONA_HISTORY_MAX_MESSAGES`, `PERSONA_HISTORY_TTL_SECONDS` e `PERSONA_RATE_LIMIT_MS`.
- **Persona:** `src/persona.js` contém o system prompt completo da Mila e a função pura `podeResponder` para cooldown por remetente com `Map` injetado. Cobertura: 5 testes em `tests/messageHandler.test.js` (via persona.test integrada).
- **Cliente Groq:** `src/services/llm.js` contém `createGroqClient`, `buildChatPayload`, `truncateHistory`, `normalizeHistory` e helpers de timeout, fallback imediato após 429 e circuit breaker após dois 429 em até 60 segundos. Cobertura: 14 testes em `tests/messageHandler.test.js` (via llm.test integrada), todos com `fetchImpl` fake e sem rede real.
- **Memória da persona:** `src/services/memory.js` com histórico Redis/local, TTL, LRU, escritas serializadas por chat, dirty flags, revisions e tombstones. Cobertura: 13 testes em `tests/memory.test.js`.
- **Handler da Mila:** `src/handlers/personaHandler.js` exporta `criarPersonaHandler` que retorna `async function onFallbackMessage(ctx)`. Fluxo: valida ctx, sem `GROQ_API_KEY` avisa uma vez e retorna, consulta cooldown, lê histórico, cria cliente Groq lazy, chama `generate({ systemPrompt, history, userMessage })`, envia `ctx.reply({ text })` e só depois grava usuário e assistente. Erros geram warning técnico sem conteúdo da mensagem. Cobertura: 5 testes em `tests/personaHandler.test.js`.
- **Integração:** `index.js` importa estaticamente `criarPersonaHandler` e registra via `setFallbackMessageHandler` **antes** de `startConnection`. Ordem de registro está correta e não é a causa provável da falha.
- **Normalização de JIDs:** `src/utils/messageParser.js` exporta `normalizeJid(jid)` que remove apenas o sufixo de dispositivo (`:34`) antes do `@`, preservando usuário e domínio (`@s.whatsapp.net` ou `@lid`). Aplicada em `src/handlers/messageHandler.js` para comparar `mentionedJid` e `contextInfo.participant` contra `botJids`. Cobertura: 7 testes em `tests/messageHandler.test.js`.
- **Total da suíte:** 69 testes verdes em `node --test`.

## Status em produção

**Mila está detectando menções, mas a chamada à API Groq está falhando.**

### O que foi validado

1. **Detecção de menção:** após o commit `6cd22ce`, o log `[persona]` passou a aparecer em produção quando o bot é mencionado. Isso confirma que a normalização de JIDs resolveu o problema de detecção.
2. **Chave configurada:** o aviso `GROQ_API_KEY is not configured` não aparece mais, indicando que a variável está definida no Render.
3. **Erro HTTP da Groq:** a chamada à API retorna `LLM_HTTP_ERROR` (não-429). O commit `5e93812` adicionou log do código de status HTTP exato para facilitar o diagnóstico.

### O que falta

- **Diagnóstico do erro HTTP:** aguardar próximo deploy (com o commit `5e93812`) e mencionar o bot para ver o código de status exato (401/403/400/500).
- **Correção da chave/modelo:** dependendo do status, pode ser necessário gerar nova chave no console Groq ou verificar permissões do modelo.

### Hipóteses do erro HTTP

| Código | Causa provável | Ação |
|--------|----------------|------|
| 401 | Chave inválida/expirada | Gerar nova chave no console Groq |
| 403 | Chave sem permissão para o modelo | Verificar acesso ao `llama-3.3-70b-versatile` |
| 400 | Payload inválido | Revisar `buildChatPayload` (improvável) |
| 404 | Modelo não existe | Verificar nome do modelo |
| 500/502/503 | Groq fora do ar | Aguardar e tentar novamente |

## Restrições que continuam valendo

- Produção não pode quebrar.
- Nenhuma dependência nova.
- Não rodar `npm start`.
- Não fazer `git push`.
- Não configurar `GROQ_API_KEY` real.
- Não commitar nada de `.env`.
- Nunca commitar `auth_info/`, `node_modules/`, credenciais, tokens ou números reais.
- Nunca logar `GROQ_API_KEY`, credenciais ou conteúdo completo das mensagens.
- Nenhuma rede real em testes.
- Sem `Promise.all` em envio de figurinha.
- Commits em inglês com prefixo convencional e sem `Co-Authored-By` de IA.
- Não modificar testes existentes para esconder regressões.
- Não editar `commands/`, `src/whatsapp/`, `src/auth/`, Dockerfile ou manifests sem autorização nova e explícita.

## Próximos passos

1. **Deploy do commit `5e93812`** (push para o Render) para ver o código de status HTTP exato.
2. **Mencionar o bot** no WhatsApp (`@MILA BOT oi`) e verificar o log `[llm] Groq HTTP error model=... status=...`.
3. **Corrigir a chave ou modelo** conforme o status retornado.
4. **Validar resposta da Mila** após correção.
