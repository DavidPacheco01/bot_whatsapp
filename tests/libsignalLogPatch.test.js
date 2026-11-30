import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sanitizeSessionLogs } from '../scripts/patch-libsignal-logs.js';

test('redacts session objects from libsignal lifecycle logs and is idempotent', () => {
  const source = [
    'console.warn("Session already closed", session);',
    'console.info("Closing session:", session);',
    'console.info("Opening session:", session);',
    'console.info("Removing old closed session:", oldestSession);',
  ].join('\n');
  const result = sanitizeSessionLogs(source);
  assert.doesNotMatch(result, /session\);|oldestSession\);/);
  assert.equal(sanitizeSessionLogs(result), result);
});
