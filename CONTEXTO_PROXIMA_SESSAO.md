# Contexto — Retomada do bot_whatsapp

## Estado atual (2026-11-28)

- **Repo:** https://github.com/DavidPacheco01/bot_whatsapp.git
- **Branch:** main
- **Testes:** `npm test` confirmado em **44/44**, sem falhas ou cancelamentos.
- **Push:** nenhum push desta etapa foi realizado.

Últimos commits (`git log --oneline -3`):

```text
3082084 feat: add Mila persona system prompt, cooldown and Groq client (not wired yet)
e139fa2 fix: resolve fallback handler dynamically and add Groq/persona config vars
af0dfc2 docs: sync context files with current architecture and commands
```

## O que já existe e está testado

- **Fallback dinâmico:** `setFallbackMessageHandler` mantém um registro mutável de módulo, consultado a cada mensagem elegível e preservado nas reconexões do Baileys. Um parâmetro explícito de `onFallbackMessage` ainda tem precedência. Cobertura: **3 testes** em `tests/fallbackRegistry.test.js`.
- **Configuração:** `src/config.js` contém as seis novas variáveis `GROQ_API_KEY`, `GROQ_MODEL`, `GROQ_FALLBACK_MODEL`, `PERSONA_HISTORY_MAX_MESSAGES`, `PERSONA_HISTORY_TTL_SECONDS` e `PERSONA_RATE_LIMIT_MS`.
- **Persona desconectada:** `src/persona.js` contém o system prompt completo da Mila e a função pura `podeResponder` para cooldown por remetente com `Map` injetado. Cobertura: **5 testes** em `tests/persona.test.js`.
- **Cliente Groq desconectado:** `src/services/llm.js` contém funções puras de normalização/truncamento/payload e `createGroqClient`, com timeout, fallback imediato após 429 e circuit breaker após dois 429 em até 60 segundos. Cobertura: **14 testes** em `tests/llm.test.js`, todos com `fetchImpl` fake e sem rede real.

## O que existe, mas ainda NÃO tem teste

- `src/services/memory.js` (**249 linhas**) tem sintaxe validada com `node --check`, mas ainda não possui teste próprio e **não foi commitado**.
- A fábrica cria no máximo um client TCP/REST por instância, mantém fallback local LRU e aplica TTL nas escritas remotas.
- As escritas remotas são serializadas por chat com um `Map` de Promises (`pendingWrites`), incluindo controle de revisão local para impedir que uma resposta antiga sobrescreva estado mais recente.
- `tests/memory.test.js` **ainda não existe**.

## O que falta, em ordem

1. Criar `tests/memory.test.js`, sem rede real, cobrindo Map/LRU, Redis REST/TCP fake, falhas de leitura/escrita/remoção, isolamento por chat e TTL.
2. Rodar toda a suíte e só então commitar `src/services/memory.js` com seu teste.
3. Integrar `llm.js`, `persona.js` e `memory.js` em uma função `onFallbackMessage` real dentro de `persona.js` ou em um novo arquivo.
4. Registrar essa função via `setFallbackMessageHandler`, substituindo o placeholder `setFallbackMessageHandler(async () => {})` em `index.js`, e concluir a configuração necessária, incluindo o prefixo Redis independente da persona.
5. Rodar tudo novamente, revisar o fluxo e os segredos, decidir o commit final e somente depois considerar push.

## Produção

**NADA do que foi implementado para a Mila está ativo em produção.** Os módulos de persona, LLM e memória não são importados pelo fluxo real do bot. `index.js` ainda registra apenas um fallback no-op antes de `startConnection`. O bot se comporta hoje exatamente como antes desta sessão: responde aos comandos existentes e não conversa via LLM.

## Estado do working tree após esta atualização

- `CONTEXTO_PROXIMA_SESSAO.md`: modificado, propositalmente ainda não commitado.
- `src/services/memory.js`: não rastreado e não commitado.
- `tests/memory.test.js`: ausente; deve ser criado na próxima etapa.

## Restrições que continuam valendo

- Não editar `commands/`, `src/whatsapp/`, `src/auth/`, `Dockerfile`, `package.json`, `package-lock.json` nem os três testes originais.
- Nenhuma dependência nova.
- Confirmar `npm test` antes de qualquer commit.
- Commits em inglês com prefixo convencional e sem `Co-Authored-By` de IA.
- Não considerar push antes de concluir a integração, revisar e validar tudo.
