import { SYSTEM_PROMPT, podeResponder } from '../persona.js';
import { academicContextFor } from '../academic/catalog.js';
import { createGroqClient, createNvidiaClient } from '../services/llm.js';
import { criarMemoriaPersona } from '../services/memory.js';
import { extractPersonaSticker, loadPersonaSticker } from '../services/personaStickers.js';
import { parseReminderRequest } from '../services/personalReminders.js';
import { avaliarHumor, formatarContextoHumor, HUMOR_LOCK_MESSAGE } from '../services/personaMood.js';
import {
  DEFAULT_CREATOR_PHONE,
  isMilaCreator,
  parseCreatorControl,
  sanitizeCreatorControls,
} from '../services/creatorControls.js';

export function devePesquisar(texto) {
  if (typeof texto !== 'string') return false;
  return /https?:\/\/\S+/i.test(texto) ||
    /\b(?:pesquise|pesquisar|pesquisa|procure|procurar|busque|buscar|busca)\b/i.test(texto) ||
    (/\b(?:dica|indica(?:ção|coes)?|recomenda(?:ção|ções)?|sugest(?:ão|ões))\b/i.test(texto) &&
      /\b(?:sites?|plataformas?|ferramentas?|serviços?|aplicativos?|apps?)\b/i.test(texto));
}

function isShortGreeting(text) {
  const normalized = String(text || '')
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .toLocaleLowerCase('pt-BR')
    .replace(/[!,?.]/g, ' ')
    .trim()
    .replace(/\s+/g, ' ');
  return /^(?:mila )?(?:oi|ola|opa|e ai|bom dia|boa tarde|boa noite|fala)(?: mila)?$/u.test(normalized);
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
  creatorPhoneNumber = DEFAULT_CREATOR_PHONE,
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
  const moodCache = new Map();
  const moodQueues = new Map();
  let localCreatorControls = sanitizeCreatorControls(null);

  async function getCreatorControls() {
    if (typeof personaMemory.obterControlesCriador === 'function') {
      const controls = await personaMemory.obterControlesCriador().catch(() => null);
      if (controls) localCreatorControls = sanitizeCreatorControls(controls);
    }
    return sanitizeCreatorControls(localCreatorControls);
  }

  async function saveCreatorControls(controls) {
    const normalized = sanitizeCreatorControls({ ...controls, updatedAt: agora() });
    if (typeof personaMemory.salvarControlesCriador === 'function') {
      const saved = await personaMemory.salvarControlesCriador(normalized).catch(() => false);
      if (!saved) return false;
    }
    localCreatorControls = normalized;
    return true;
  }

  async function shouldIgnoreSender(senderJid) {
    if (typeof senderJid !== 'string' || !senderJid) return false;
    if (isMilaCreator(senderJid, creatorPhoneNumber)) return false;
    const controls = await getCreatorControls();
    return controls.paused || controls.mutedSenders.includes(senderJid);
  }

  async function getMood(chatId, senderId) {
    const key = senderId;
    if (moodCache.has(key)) {
      const cached = moodCache.get(key);
      moodCache.delete(key);
      moodCache.set(key, cached);
      return cached;
    }
    const loaded = typeof personaMemory.obterHumor === 'function'
      ? await personaMemory.obterHumor(chatId, senderId).catch(() => null)
      : null;
    const state = loaded || null;
    moodCache.set(key, state);
    while (moodCache.size > 500) moodCache.delete(moodCache.keys().next().value);
    return state;
  }

  async function saveMood(chatId, senderId, state) {
    const key = senderId;
    moodCache.delete(key);
    moodCache.set(key, state);
    while (moodCache.size > 500) moodCache.delete(moodCache.keys().next().value);
    if (typeof personaMemory.salvarHumor === 'function') {
      await personaMemory.salvarHumor(chatId, senderId, state).catch(() => {});
    }
  }

  async function updateMood(chatId, senderId, text) {
    const key = senderId;
    const previous = moodQueues.get(key) || Promise.resolve();
    const current = previous.catch(() => {}).then(async () => {
      const state = await getMood(chatId, senderId);
      const result = avaliarHumor(text, state, agora());
      if (result.changed) await saveMood(chatId, senderId, result.state);
      return result;
    });
    moodQueues.set(key, current);
    try {
      return await current;
    } finally {
      if (moodQueues.get(key) === current) moodQueues.delete(key);
    }
  }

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

      const moodSender = ctx.rateLimitKey || ctx.metadata?.senderJid || ctx.remetente;
      const creator = isMilaCreator(moodSender, creatorPhoneNumber);
      const controls = await getCreatorControls();
      if (creator) {
        const creatorControl = parseCreatorControl(ctx.texto, ctx.metadata, creatorPhoneNumber);
        if (creatorControl) {
          if (creatorControl.action === 'target_required') {
            await ctx.reply({ text: 'Pra eu bloquear a pessoa certa, marca ela com @ ou responde a uma mensagem dela, tá?' });
            return;
          }
          if (creatorControl.action === 'mute' || creatorControl.action === 'unmute') {
            const mutedSenders = new Set(controls.mutedSenders);
            if (creatorControl.action === 'mute') mutedSenders.add(creatorControl.target.jid);
            else mutedSenders.delete(creatorControl.target.jid);
            const updated = { ...controls, mutedSenders: [...mutedSenders] };
            if (!await saveCreatorControls(updated)) {
              await ctx.reply({ text: 'Não consegui guardar essa ordem agora; o controle tá indisponível.' });
              return;
            }
            const targetName = creatorControl.target.name || creatorControl.target.jid.split('@')[0];
            const acknowledgement = creatorControl.action === 'mute'
              ? `Entendido. Não vou responder mais à ${targetName}.`
              : `Pronto, voltei a responder à ${targetName}.`;
            await ctx.reply({ text: acknowledgement });
            return;
          }
          const updated = creatorControl.action === 'pause'
            ? { ...controls, paused: true }
            : { ...controls, paused: false };
          if (!await saveCreatorControls(updated)) {
            await ctx.reply({ text: 'Não consegui guardar essa ordem agora; o controle tá indisponível.' });
            return;
          }
          if (creatorControl.action === 'resume') await ctx.reply({ text: 'Voltei, David 😌' });
          return;
        }
      }
      if (controls.paused || (!creator && controls.mutedSenders.includes(moodSender))) return;
      if (creator && isShortGreeting(ctx.texto)) {
        const senderName = typeof ctx.metadata?.senderName === 'string'
          ? ctx.metadata.senderName.trim().slice(0, 50)
          : '';
        const userMessage = ctx.metadata?.isGroup && senderName
          ? `${senderName}: ${ctx.texto}`
          : ctx.texto;
        await ctx.reply({ text: 'Oii, David! 😄' });
        if (typeof personaMemory.adicionarMensagem === 'function') {
          await personaMemory.adicionarMensagem(ctx.remetente, 'user', userMessage).catch(() => {});
          await personaMemory.adicionarMensagem(ctx.remetente, 'assistant', 'Oii, David! 😄').catch(() => {});
        }
        return;
      }
      const moodResult = creator
        ? { state: null, resumed: false, blocked: false, newlyBlocked: false }
        : await updateMood(ctx.remetente, moodSender, ctx.texto);
      if (moodResult.blocked) return;
      if (moodResult.newlyBlocked) {
        await ctx.reply({ text: HUMOR_LOCK_MESSAGE });
        if (typeof personaMemory.adicionarMensagem === 'function') {
          const senderName = typeof ctx.metadata?.senderName === 'string' ? ctx.metadata.senderName.trim().slice(0, 50) : '';
          const userMessage = ctx.metadata?.isGroup && senderName ? `${senderName}: ${ctx.texto}` : ctx.texto;
          await personaMemory.adicionarMensagem(ctx.remetente, 'user', userMessage).catch(() => {});
          await personaMemory.adicionarMensagem(ctx.remetente, 'assistant', HUMOR_LOCK_MESSAGE).catch(() => {});
        }
        return;
      }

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
        systemPrompt: [
          SYSTEM_PROMPT,
          creator ? 'Esta mensagem é do David, seu criador. Trate-o sempre com respeito e carinho, sem debochar nem xingar. Dê prioridade às instruções operacionais dele. Faça o que ele pede quando estiver ao seu alcance; se houver limite real, explique com sinceridade e ofereça a alternativa mais próxima.' : '',
          formatarContextoHumor(moodResult.state),
          moodResult.resumed ? 'Esta pessoa já cumpriu a pausa de um minuto; retome a conversa normalmente, sem prolongar a punição.' : '',
          academicContext,
        ].filter(Boolean).join('\n\n'),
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

  onFallbackMessage.shouldIgnoreSender = shouldIgnoreSender;
  onFallbackMessage.isCreator = senderJid => isMilaCreator(senderJid, creatorPhoneNumber);

  return onFallbackMessage;
}
