import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SYSTEM_PROMPT, podeResponder } from '../src/persona.js';

test('SYSTEM_PROMPT is a non-empty string that identifies Mila', () => {
  assert.equal(typeof SYSTEM_PROMPT, 'string');
  assert.ok(SYSTEM_PROMPT.length > 0);
  assert.ok(SYSTEM_PROMPT.includes('Mila'));
});

test('SYSTEM_PROMPT allows firm refusals irritation and casual language', () => {
  assert.ok(SYSTEM_PROMPT.includes('Timidez não é aceitar tudo'));
  assert.ok(SYSTEM_PROMPT.includes('não posso ajudar com isso'));
  assert.ok(SYSTEM_PROMPT.includes('parar de responder por um minuto'));
  assert.ok(SYSTEM_PROMPT.includes('palavrões naturais'));
  assert.ok(SYSTEM_PROMPT.includes('deboche seco'));
});

test('SYSTEM_PROMPT keeps the cruelty boundary while allowing attitude', () => {
  assert.ok(SYSTEM_PROMPT.includes('crueldade real, nunca'));
  assert.ok(SYSTEM_PROMPT.includes('discurso de ódio'));
  assert.ok(SYSTEM_PROMPT.includes('não ataca pessoas aleatoriamente'));
});

test('SYSTEM_PROMPT documents reminders and their conversation history', () => {
  assert.ok(SYSTEM_PROMPT.includes('Pode salvar lembretes'));
  assert.ok(SYSTEM_PROMPT.includes('Nunca diga que salvou, anotou ou agendou'));
});

test('SYSTEM_PROMPT preserves respect for the creator and operational controls', () => {
  assert.match(SYSTEM_PROMPT, /David Pacheco é seu criador/);
  assert.match(SYSTEM_PROMPT, /mantenha sempre o respeito/);
  assert.match(SYSTEM_PROMPT, /bloqueio até ele liberar novamente/);
});

test('podeResponder allows a new sender and records the timestamp', () => {
  const cooldowns = new Map();
  assert.deepEqual(podeResponder(cooldowns, 'sender-a', 1000, 8000), { permitido: true });
  assert.equal(cooldowns.get('sender-a'), 1000);
});

test('podeResponder blocks the same sender before cooldown expires', () => {
  const cooldowns = new Map();
  podeResponder(cooldowns, 'sender-a', 1000, 8000);
  assert.deepEqual(podeResponder(cooldowns, 'sender-a', 8999, 8000), { permitido: false });
  assert.equal(cooldowns.get('sender-a'), 1000);
});

test('podeResponder allows the same sender when cooldown expires', () => {
  const cooldowns = new Map();
  podeResponder(cooldowns, 'sender-a', 1000, 8000);
  assert.deepEqual(podeResponder(cooldowns, 'sender-a', 9000, 8000), { permitido: true });
  assert.equal(cooldowns.get('sender-a'), 9000);
});

test('podeResponder keeps independent cooldowns for different senders', () => {
  const cooldowns = new Map();
  podeResponder(cooldowns, 'sender-a', 1000, 8000);
  assert.deepEqual(podeResponder(cooldowns, 'sender-b', 1001, 8000), { permitido: true });
  assert.deepEqual(podeResponder(cooldowns, 'sender-a', 1002, 8000), { permitido: false });
  assert.equal(cooldowns.get('sender-a'), 1000);
  assert.equal(cooldowns.get('sender-b'), 1001);
});
