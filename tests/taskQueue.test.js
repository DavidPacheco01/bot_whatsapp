import { test } from 'node:test';
import assert from 'node:assert/strict';
import { TaskQueue } from '../src/services/taskQueue.js';

const wait = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds));

test('tasks run sequentially with concurrency one', async () => {
  const queue = new TaskQueue({ delayMs: 0 });
  const events = [];
  let active = 0;
  let maximumActive = 0;
  const task = (id, duration) => async () => {
    active += 1;
    maximumActive = Math.max(maximumActive, active);
    events.push(`start-${id}`);
    await wait(duration);
    events.push(`end-${id}`);
    active -= 1;
    return id;
  };

  const results = await Promise.all([
    queue.enqueue(task('a', 20)),
    queue.enqueue(task('b', 1)),
    queue.enqueue(task('c', 1)),
  ]);
  assert.deepEqual(results, ['a', 'b', 'c']);
  assert.deepEqual(events, ['start-a', 'end-a', 'start-b', 'end-b', 'start-c', 'end-c']);
  assert.equal(maximumActive, 1);
  assert.equal(queue.pending, 0);
});

test('a rejected task does not poison the queue', async () => {
  const queue = new TaskQueue({ delayMs: 0 });
  await assert.rejects(queue.enqueue(async () => { throw new Error('expected'); }), /expected/);
  assert.equal(await queue.enqueue(async () => 'ok'), 'ok');
  assert.equal(queue.pending, 0);
});

test('delay is applied between task executions', async () => {
  const queue = new TaskQueue({ delayMs: 30 });
  const starts = [];
  await queue.enqueue(async () => starts.push(Date.now()));
  await queue.enqueue(async () => starts.push(Date.now()));
  assert.ok(starts[1] - starts[0] >= 20, `delay was ${starts[1] - starts[0]}ms`);
});

test('batch enforces its limit and preserves input order', async () => {
  const queue = new TaskQueue({ delayMs: 0, maxBatchSize: 3 });
  const executed = [];
  const tasks = Array.from({ length: 6 }, (_, index) => async () => {
    executed.push(index);
    return index;
  });
  const results = await queue.enqueueBatch(tasks);
  assert.deepEqual(executed, [0, 1, 2]);
  assert.deepEqual(results.map(result => result.value), [0, 1, 2]);
  assert.ok(results.every(result => result.status === 'fulfilled'));
});

test('batch continues after individual failures', async () => {
  const queue = new TaskQueue({ delayMs: 0, maxBatchSize: 15 });
  const executed = [];
  const results = await queue.enqueueBatch([
    async () => { executed.push(1); throw new Error('one'); },
    async () => { executed.push(2); return 2; },
  ]);
  assert.deepEqual(executed, [1, 2]);
  assert.equal(results[0].status, 'rejected');
  assert.equal(results[1].value, 2);
});

test('enqueue validates task input', () => {
  const queue = new TaskQueue();
  assert.throws(() => queue.enqueue(null), /Task must be a function/);
});
