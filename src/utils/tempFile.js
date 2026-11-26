import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export async function withTempDirectory(prefix, callback) {
  const directory = await mkdtemp(join(tmpdir(), `bot-zap-${prefix}-`));
  try {
    return await callback({
      directory,
      path: name => join(directory, name),
      write: (name, data) => writeFile(join(directory, name), data),
      read: name => readFile(join(directory, name)),
    });
  } finally {
    await rm(directory, {
      recursive: true,
      force: true,
      maxRetries: 3,
      retryDelay: 100,
    });
  }
}
