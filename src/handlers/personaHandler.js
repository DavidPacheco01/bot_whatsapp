import { SYSTEM_PROMPT, podeResponder } from '../persona.js';
import { createGroqClient } from '../services/llm.js';
import { criarMemoriaPersona } from '../services/memory.js';

export function criarPersonaHandler({
  groqApiKey = '',
  groqModel = 'llama-3.3-70b-versatile',
  groqFallbackModel = 'llama-3.1-8b-instant',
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
        ctx.remetente,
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
      const response = await activeLlmClient.generate({
        systemPrompt: SYSTEM_PROMPT,
        history,
        userMessage: ctx.texto,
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
