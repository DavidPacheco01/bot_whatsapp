import { test } from 'node:test';
import assert from 'node:assert/strict';
import { avaliarHumor, formatarContextoHumor, HUMOR_LOCK_MESSAGE } from '../src/services/personaMood.js';

test('compliments increase joy and affection without changing another sender state', () => {
  const state = avaliarHumor('Mila, diva, arrasou!', null, 1000);
  assert.equal(state.changed, true);
  assert.equal(state.state.joy, 63);
  assert.equal(state.state.affection, 56);
  assert.equal(state.state.stress, 5);
});

test('repeated strong insults trigger a one minute individual pause', () => {
  let state = null;
  let result;
  for (const now of [1000, 9000, 17000]) {
    result = avaliarHumor('Mila, vai se foder', state, now);
    state = result.state;
  }

  assert.equal(result.newlyBlocked, true);
  assert.equal(result.state.blockedUntil, 77000);
  assert.equal(result.state.stress, 30);
  assert.match(HUMOR_LOCK_MESSAGE, /um minutinho sem te responder/);

  const ignored = avaliarHumor('Mila?', state, 50000);
  assert.equal(ignored.blocked, true);
  assert.equal(ignored.changed, false);
  assert.deepEqual(ignored.state, state);

  const resumed = avaliarHumor('Mila, voltei', state, 77000);
  assert.equal(resumed.blocked, false);
  assert.equal(resumed.resumed, true);
  assert.equal(resumed.state.blockedUntil, 0);
});

test('mood gradually returns toward baseline and supplies concise context', () => {
  const state = { joy: 95, stress: 70, affection: 80, blockedUntil: 0, updatedAt: 1000 };
  const result = avaliarHumor('oi', state, 61_000);
  assert.equal(result.state.joy, 93);
  assert.equal(result.state.stress, 67);
  assert.equal(result.state.affection, 79);
  assert.match(formatarContextoHumor(result.state), /alegria 93\/100/);
});
