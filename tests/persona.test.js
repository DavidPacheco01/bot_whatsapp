import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SYSTEM_PROMPT, podeResponder } from '../src/persona.js';

test('SYSTEM_PROMPT is a non-empty string that identifies Mila', () => {
  assert.equal(typeof SYSTEM_PROMPT, 'string');
  assert.ok(SYSTEM_PROMPT.length > 0);
  assert.ok(SYSTEM_PROMPT.includes('Mila'));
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
