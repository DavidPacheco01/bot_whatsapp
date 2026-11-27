import { createServer } from 'node:http';
import { lastUpsertState } from '../state/lastUpsert.js';

export function startHealthServer({ port, bindAddress = '0.0.0.0', token = '', initialStatus = 'starting' }) {
  let whatsappStatus = initialStatus;

  function isAuthorized(request) {
    if (!token) return true;
    const auth = request.headers.authorization || '';
    return auth === `Bearer ${token}`;
  }

  const server = createServer((request, response) => {
    if (!isAuthorized(request)) {
      response.writeHead(401, { 'content-type': 'application/json; charset=utf-8' });
      response.end(JSON.stringify({ error: 'Unauthorized' }));
      return;
    }
    const path = request.url?.split('?')[0];
    if (request.method !== 'GET' || !['/', '/health', '/debug/last-upsert'].includes(path)) {
      response.writeHead(404, { 'content-type': 'application/json; charset=utf-8' });
      response.end(JSON.stringify({ error: 'Not found' }));
      return;
    }

    if (path === '/debug/last-upsert') {
      response.writeHead(200, {
        'content-type': 'application/json; charset=utf-8',
        'cache-control': 'no-store',
      });
      response.end(JSON.stringify(lastUpsertState));
      return;
    }

    response.writeHead(200, {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
    });
    response.end(JSON.stringify({
      status: 'ok',
      uptime: Math.floor(process.uptime()),
      whatsapp: whatsappStatus,
    }));
  });

  server.keepAliveTimeout = 5000;
  server.headersTimeout = 10000;

  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, bindAddress, () => {
      server.off('error', reject);
      console.log(`[health] Listening on ${bindAddress}:${port}`);
      resolve({
        server,
        setWhatsAppStatus(status) {
          whatsappStatus = status;
        },
        close: () => new Promise((closeResolve, closeReject) => {
          server.close(error => error ? closeReject(error) : closeResolve());
        }),
      });
    });
  });
}
