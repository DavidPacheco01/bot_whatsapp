export const DEFAULT_TASK_DELAY_MS = 1200;
export const MAX_BATCH_SIZE = 15;

const wait = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds));

export class TaskQueue {
  #tail = Promise.resolve();
  #nextRunAt = 0;
  #pending = 0;

  constructor({ delayMs = DEFAULT_TASK_DELAY_MS, maxBatchSize = MAX_BATCH_SIZE } = {}) {
    this.delayMs = delayMs;
    this.maxBatchSize = maxBatchSize;
  }

  get pending() {
    return this.#pending;
  }

  enqueue(task) {
    if (typeof task !== 'function') throw new TypeError('Task must be a function');

    this.#pending += 1;
    const result = this.#tail.then(async () => {
      const delay = Math.max(0, this.#nextRunAt - Date.now());
      if (delay) await wait(delay);

      try {
        return await task();
      } finally {
        this.#nextRunAt = Date.now() + this.delayMs;
        this.#pending -= 1;
      }
    });

    this.#tail = result.then(() => undefined, () => undefined);
    return result;
  }

  async enqueueBatch(tasks) {
    if (!Array.isArray(tasks)) throw new TypeError('Tasks must be an array');

    const results = [];
    for (const task of tasks.slice(0, this.maxBatchSize)) {
      try {
        results.push({ status: 'fulfilled', value: await this.enqueue(task) });
      } catch (reason) {
        results.push({ status: 'rejected', reason });
      }
    }
    return results;
  }
}

export const taskQueue = new TaskQueue();
