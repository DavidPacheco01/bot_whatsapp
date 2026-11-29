import { SYSTEM_PROMPT, podeResponder } from '../persona.js';
import { academicContextFor } from '../academic/catalog.js';
import { createGroqClient, createNvidiaClient } from '../services/llm.js';
import { criarMemoriaPersona } from '../services/memory.js';

export function devePesquisar(texto) {
  if (typeof texto !== 'string') return false;
  return /https?:\/\/\S+/i.test(texto) ||
    /\b(?:pesquise|pesquisar|pesquisa|procure|procurar|busque|buscar|busca)\b/i.test(texto);
}

export function criarPersonaHandler({
  nvidiaApiKey = '',
  nvidiaModel = 'nvidia/nemotron-3.5-super-vl-120b-a12b',
  groqApiKey = '',
  groqModel = 'openai/gpt-oss-20b',
  groqFallbackModel = 'openai/gpt-oss-120b',
  personaRateLimitMs = 8000,
  redisUrl = '',
  redisToken = '',
  redisPrefix = 'bot-zap:persona:',
  personaHistoryTtlSeconds = 86400,
  personaHistoryMaxMessages = 60,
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

  const onFallbackMessage = async function onFallbackMessage(ctx) {
    try {
      if (
        !ctx ||
        typeof ctx.texto !== 'string' ||
        !ctx.texto.trim() ||
        typeof ctx.remetente !== 'string' ||
        !ctx.remetente ||
        typeof ctx.reply !== 'function'
      ) return;

      if (!nvidiaApiKey && !groqApiKey) {
        if (!missingKeyWarningShown) {
          missingKeyWarningShown = true;
          console.warn('[persona] No LLM API key is configured; persona replies are disabled');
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
        const groqClient = groqApiKey ? createGroqClient({
          apiKey: groqApiKey,
          primaryModel: groqModel,
          fallbackModel: groqFallbackModel,
          fetchImpl,
        }) : null;
        activeLlmClient = nvidiaApiKey
          ? createNvidiaClient({
            apiKey: nvidiaApiKey,
            model: nvidiaModel,
            searchClient: groqClient,
            fallbackClient: groqClient,
            fetchImpl,
          })
          : groqClient;
      }
      const quotedText = typeof ctx.metadata?.quotedText === 'string'
        ? ctx.metadata.quotedText.slice(0, 2500)
        : '';
      const userMessage = quotedText
        ? `Mensagem atual: ${ctx.texto}\n\nMensagem citada como contexto: ${quotedText}`
        : ctx.texto;
      const academicContext = academicContextFor([ctx.texto, quotedText].filter(Boolean).join('\n'));
      const response = await activeLlmClient.generate({
        systemPrompt: academicContext
          ? `${SYSTEM_PROMPT}\n\n${academicContext}`
          : SYSTEM_PROMPT,
        history,
        userMessage,
        webSearch: devePesquisar(ctx.texto),
      });

      await ctx.reply({ text: response });
      await personaMemory.adicionarMensagem(ctx.remetente, 'user', userMessage);
      await personaMemory.adicionarMensagem(ctx.remetente, 'assistant', response);
    } catch (error) {
      const reason = error?.code || error?.name || 'unknown error';
      const status = error?.status ? ` http=${error.status}` : '';
      console.warn(`[persona] Fallback failed: ${reason}${status}`);
    }
  };

  onFallbackMessage.rememberAssistantMessage = async (chatId, text) => {
    if (typeof chatId !== 'string' || !chatId || typeof text !== 'string' || !text.trim()) return;
    await personaMemory.adicionarMensagem(chatId, 'assistant', text);
  };

  return onFallbackMessage;
}
