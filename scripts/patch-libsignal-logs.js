import { readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export function sanitizeSessionLogs(source) {
  return source
    .replace('console.warn("Session already closed", session);', 'console.warn("Session already closed");')
    .replace('console.info("Closing session:", session);', 'console.info("Closing session");')
    .replace('console.info("Opening session:", session);', 'console.info("Opening session");')
    .replace('console.info("Removing old closed session:", oldestSession);', 'console.info("Removing old closed session");');
}

async function main() {
  const target = resolve('node_modules/libsignal/src/session_record.js');
  let source;
  try {
    source = await readFile(target, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') {
      console.warn('[security] libsignal session-log patch target not found; check the installed dependency version');
      return;
    }
    throw error;
  }

  const sanitized = sanitizeSessionLogs(source);
  if (sanitized !== source) await writeFile(target, sanitized, 'utf8');
  if (/console\.(?:info|warn)\([^\n]*,\s*(?:session|oldestSession)\b/.test(sanitized)) {
    console.warn('[security] libsignal may still log session objects; review the installed dependency source');
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  await main();
}
