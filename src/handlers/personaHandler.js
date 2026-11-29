import { SYSTEM_PROMPT, podeResponder } from '../persona.js';
import { academicContextFor } from '../academic/catalog.js';
import { createGroqClient } from '../services/llm.js';
import { criarMemoriaPersona } from '../services/memory.js';

export function devePesquisar(texto) {
  if (typeof texto !== 'string') return false;
  return /https?:\/\/\S+/i.test(texto) ||
    /\b(?:pesquise|pesquisar|pesquisa|procure|procurar|busque|buscar|busca)\b/i.test(texto);
}

export function criarPersonaHandler({
  groqApiKey = '',
  groqModel = 'openai/gpt-oss-20b',
  groqFallbackModel = 'openai/gpt-oss-120b',
  personaRateLimitMs = 8000,
  redisUrl = '',
  redisToken = '',
  redisPrefix = 'bot-zap:persona:',
  personaHistoryTtlSeconds = 21600,
  personaHistoryMaxMessages = 12,
  llmClient = null,
  memory = null,
  podeResponderImpl = podeResponder,
  agora = () => Date.now(),
  cooldownMap = new Map(),
  fetchImpl = globalThis.fetch,
} = {}) {
  let activeLlmClient = llmClient;
  let missingKeyWarningShown = false;
  const personaMemory = memory || criarMemoriaPersona({
    redisUrl,
    redisToken,
    redisPrefix,
    ttlSeconds: personaHistoryTtlSeconds,
    maxMessages: personaHistoryMaxMessages,
    fetchImpl,
  });

  return async function onFallbackMessage(ctx) {
    try {
      if (
        !ctx ||
        typeof ctx.texto !== 'string' ||
        !ctx.texto.trim() ||
        typeof ctx.remetente !== 'string' ||
        !ctx.remetente ||
        typeof ctx.reply !== 'function'
      ) return;

      if (!groqApiKey) {
        if (!missingKeyWarningShown) {
          missingKeyWarningShown = true;
          console.warn('[persona] GROQ_API_KEY is not configured; persona replies are disabled');
        }
        return;
      }

      const { permitido } = podeResponderImpl(
        cooldownMap,
        ctx.rateLimitKey || ctx.remetente,
        agora(),
        personaRateLimitMs,
      );
      if (!permitido) return;

      const history = await personaMemory.obterHistorico(ctx.remetente);
      if (!activeLlmClient) {
        activeLlmClient = createGroqClient({
          apiKey: groqApiKey,
          primaryModel: groqModel,
          fallbackModel: groqFallbackModel,
          fetchImpl,
        });
      }
      const academicContext = academicContextFor([
        ctx.texto,
        ctx.metadata?.quotedText,
      ].filter(Boolean).join('\n'));
      const response = await activeLlmClient.generate({
        systemPrompt: academicContext
          ? `${SYSTEM_PROMPT}\n\n${academicContext}`
          : SYSTEM_PROMPT,
        history,
        userMessage: ctx.texto,
        webSearch: devePesquisar(ctx.texto),
      });

      await ctx.reply({ text: response });
      await personaMemory.adicionarMensagem(ctx.remetente, 'user', ctx.texto);
      await personaMemory.adicionarMensagem(ctx.remetente, 'assistant', response);
    } catch (error) {
      const reason = error?.code || error?.name || 'unknown error';
      const status = error?.status ? ` http=${error.status}` : '';
      console.warn(`[persona] Fallback failed: ${reason}${status}`);
    }
  };
}
