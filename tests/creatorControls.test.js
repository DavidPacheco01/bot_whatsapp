import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_CREATOR_PHONE, isMilaCreator, parseCreatorControl } from '../src/services/creatorControls.js';

test('recognizes the configured creator by phone JID, including device suffixes', () => {
  assert.equal(isMilaCreator(`${DEFAULT_CREATOR_PHONE}:12@s.whatsapp.net`), true);
  assert.equal(isMilaCreator('12345@lid'), false);
});

test('recognizes the creator when WhatsApp exposes the legacy Brazilian mobile format', () => {
  assert.equal(isMilaCreator('559691480298@s.whatsapp.net'), true);
  assert.equal(isMilaCreator('559691480298@lid'), true);
});

test('creator can pause and resume Mila without sending an acknowledgement for pause', () => {
  assert.deepEqual(parseCreatorControl('Mila, pare de falar'), { action: 'pause', target: null });
  assert.deepEqual(parseCreatorControl('Mila, pode voltar a falar'), { action: 'resume', target: null });
});

test('creator can mute or release a specifically mentioned contact', () => {
  const metadata = { targetMentions: ['5511999999999@s.whatsapp.net'] };
  assert.deepEqual(parseCreatorControl('não responde mais', metadata), {
    action: 'mute', target: { jid: '5511999999999@s.whatsapp.net', name: '' },
  });
  assert.deepEqual(parseCreatorControl('volta a responder', metadata), {
    action: 'unmute', target: { jid: '5511999999999@s.whatsapp.net', name: '' },
  });
});

test('creator can resolve a unique person by name from recent group context', () => {
  const metadata = {
    recentConversation: [
      { senderName: 'Anny', senderJid: '5511999999999:3@s.whatsapp.net', text: 'oi' },
    ],
  };
  assert.deepEqual(parseCreatorControl('Mila, não responde mais a Anny', metadata), {
    action: 'mute', target: { jid: '5511999999999@s.whatsapp.net', name: 'Anny' },
  });
});

test('creator is asked to identify an ambiguous or unknown target instead of muting someone else', () => {
  const metadata = {
    recentConversation: [
      { senderName: 'Gabi', senderJid: '5511999999999@s.whatsapp.net' },
      { senderName: 'Gabi', senderJid: '5511888888888@s.whatsapp.net' },
    ],
  };
  assert.deepEqual(parseCreatorControl('não responde mais a Gabi', metadata), {
    action: 'target_required', target: null,
  });
  assert.deepEqual(parseCreatorControl('pare de responder Anny'), {
    action: 'target_required', target: null,
  });
  assert.deepEqual(parseCreatorControl('volta a responder Anny'), {
    action: 'target_required', target: null,
  });
});

test('legacy creator alias is never treated as a mute target', () => {
  assert.deepEqual(parseCreatorControl('não responda mais', {
    targetMentions: ['559691480298@lid'],
  }), { action: 'pause', target: null });
});
