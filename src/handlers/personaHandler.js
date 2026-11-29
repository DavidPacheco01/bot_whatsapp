import { SYSTEM_PROMPT, podeResponder } from '../persona.js';
import { academicContextFor } from '../academic/catalog.js';
import { createGroqClient, createNvidiaClient } from '../services/llm.js';
import { criarMemoriaPersona } from '../services/memory.js';
import { extractPersonaSticker, loadPersonaSticker } from '../services/personaStickers.js';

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

      const quotedText = typeof ctx.metadata?.quotedText === 'string'
        ? ctx.metadata.quotedText.slice(0, 2500)
        : '';
      const recentConversation = Array.isArray(ctx.metadata?.recentConversation)
        ? ctx.metadata.recentConversation.slice(-6).map(item => {
          const name = typeof item?.senderName === 'string' ? item.senderName.slice(0, 50) : '';
          const text = typeof item?.text === 'string' ? item.text.slice(0, 400) : '';
          return text ? `${name ? `${name}: ` : ''}${text}` : '';
        }).filter(Boolean).join('\n')
        : '';
      const history = await personaMemory.obterHistorico(ctx.remetente, {
        query: [ctx.texto, quotedText, recentConversation].filter(Boolean).join(' '),
        maxMessages: 16,
        recentMessages: 12,
        relevantExchanges: 2,
      });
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
      const senderName = typeof ctx.metadata?.senderName === 'string'
        ? ctx.metadata.senderName.trim().slice(0, 50)
        : '';
      const currentMessage = ctx.metadata?.isGroup && senderName
        ? `${senderName}: ${ctx.texto}`
        : ctx.texto;
      const userMessage = recentConversation
        ? [`Conversa recente do grupo:\n${recentConversation}`, `Mensagem atual: ${currentMessage}`,
          quotedText ? `Mensagem citada como contexto: ${quotedText}` : ''].filter(Boolean).join('\n\n')
        : quotedText
          ? `Mensagem atual: ${currentMessage}\n\nMensagem citada como contexto: ${quotedText}`
          : currentMessage;
      const academicContext = academicContextFor([ctx.texto, quotedText].filter(Boolean).join('\n'));
      const response = await activeLlmClient.generate({
        systemPrompt: academicContext
          ? `${SYSTEM_PROMPT}\n\n${academicContext}`
          : SYSTEM_PROMPT,
        history,
        userMessage,
        webSearch: devePesquisar(ctx.texto),
      });

      const { text, sticker } = extractPersonaSticker(response);
      if (text) await ctx.reply({ text });
      if (sticker) {
        const stickerBuffer = await loadPersonaSticker(sticker);
        if (stickerBuffer) await ctx.reply({ sticker: stickerBuffer });
      }
      await personaMemory.adicionarMensagem(ctx.remetente, 'user', userMessage);
      await personaMemory.adicionarMensagem(ctx.remetente, 'assistant', text || '[figurinha]');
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
