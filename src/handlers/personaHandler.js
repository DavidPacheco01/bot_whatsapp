import { SYSTEM_PROMPT, podeResponder } from '../persona.js';
import { academicContextFor } from '../academic/catalog.js';
import { createGroqClient, createNvidiaClient } from '../services/llm.js';
import { criarMemoriaPersona } from '../services/memory.js';
import { extractPersonaSticker, loadPersonaSticker } from '../services/personaStickers.js';
import { parseReminderRequest } from '../services/personalReminders.js';

export function devePesquisar(texto) {
  if (typeof texto !== 'string') return false;
  return /https?:\/\/\S+/i.test(texto) ||
    /\b(?:pesquise|pesquisar|pesquisa|procure|procurar|busque|buscar|busca)\b/i.test(texto) ||
    (/\b(?:dica|indica(?:ção|coes)?|recomenda(?:ção|ções)?|sugest(?:ão|ões))\b/i.test(texto) &&
      /\b(?:sites?|plataformas?|ferramentas?|serviços?|aplicativos?|apps?)\b/i.test(texto));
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
  let scheduleReminder = null;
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
    let cooldownIdentity = null;
    let cooldownTimestamp = null;
    try {
      if (
        !ctx ||
        typeof ctx.texto !== 'string' ||
        !ctx.texto.trim() ||
        typeof ctx.remetente !== 'string' ||
        !ctx.remetente ||
        typeof ctx.reply !== 'function'
      ) return;

      const reminderRequest = parseReminderRequest(ctx.texto);
      if (reminderRequest?.intent) {
        if (reminderRequest.error === 'time') {
          await ctx.reply({ text: 'Claro! Quando você quer que eu te lembre? Ex.: “me avisa daqui 1h para entregar a atividade”.' });
          return;
        }
        if (reminderRequest.error === 'details') {
          await ctx.reply({ text: 'O que você quer que eu te lembre?' });
          return;
        }
        if (reminderRequest.error === 'range') {
          await ctx.reply({ text: 'Consigo guardar lembretes de 1 minuto até 30 dias. Me manda o horário de novo?' });
          return;
        }
        if (!scheduleReminder) {
          await ctx.reply({ text: 'Não consigo salvar lembretes agora porque o armazenamento está indisponível. Tenta de novo daqui a pouco.' });
          return;
        }
        let reminder;
        try {
          const senderJid = [ctx.metadata?.senderJid, ctx.rateLimitKey]
            .find(jid => typeof jid === 'string' && jid.endsWith('@s.whatsapp.net'))
            || ctx.metadata?.senderJid
            || ctx.rateLimitKey;
          reminder = await scheduleReminder({
            chatJid: ctx.remetente,
            senderJid,
            senderName: ctx.metadata?.senderName,
            details: reminderRequest.details,
            delayMs: reminderRequest.delayMs,
          });
        } catch (error) {
          const reason = error?.code || error?.message || 'unknown';
          console.warn(`[persona] Reminder save failed: ${reason}`);
          await ctx.reply({ text: 'Não consegui salvar esse lembrete. Tenta de novo daqui a pouco.' });
          return;
        }
        const due = new Intl.DateTimeFormat('pt-BR', {
          timeZone: 'America/Sao_Paulo', dateStyle: 'short', timeStyle: 'short',
        }).format(new Date(reminder.dueAt));
        const confirmationText = `Salvei! Te lembro ${due}: ${reminderRequest.details}`;
        const senderName = typeof ctx.metadata?.senderName === 'string'
          ? ctx.metadata.senderName.trim().slice(0, 50)
          : '';
        const userMessage = ctx.metadata?.isGroup && senderName
          ? `${senderName}: ${ctx.texto}`
          : ctx.texto;
        await personaMemory.adicionarMensagem(ctx.remetente, 'user', userMessage);
        await personaMemory.adicionarMensagem(ctx.remetente, 'assistant', confirmationText);
        await ctx.reply({ text: confirmationText });
        return;
      }

      if (!nvidiaApiKey && !groqApiKey) {
        if (!missingKeyWarningShown) {
          missingKeyWarningShown = true;
          console.warn('[persona] No LLM API key is configured; persona replies are disabled');
        }
        await ctx.reply({ text: 'Tô sem acesso à IA agora. Tenta de novo daqui a pouco.' });
        return;
      }

      cooldownIdentity = ctx.rateLimitKey || ctx.remetente;
      cooldownTimestamp = agora();
      const { permitido } = podeResponderImpl(
        cooldownMap,
        cooldownIdentity,
        cooldownTimestamp,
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
      if (ctx?.reply) {
        if (cooldownIdentity && cooldownMap.get(cooldownIdentity) === cooldownTimestamp) {
          cooldownMap.delete(cooldownIdentity);
        }
        await ctx.reply({ text: 'Deu erro aqui e não consegui responder agora. Tenta me chamar de novo daqui a pouco.' })
          .catch(replyError => console.warn(`[persona] Error reply failed: ${replyError?.code || replyError?.name || 'error'}`));
      }
    }
  };

  onFallbackMessage.rememberAssistantMessage = async (chatId, text) => {
    if (typeof chatId !== 'string' || !chatId || typeof text !== 'string' || !text.trim()) return;
    await personaMemory.adicionarMensagem(chatId, 'assistant', text);
  };

  onFallbackMessage.setReminderScheduler = schedule => {
    scheduleReminder = typeof schedule === 'function' ? schedule : null;
  };

  return onFallbackMessage;
}
