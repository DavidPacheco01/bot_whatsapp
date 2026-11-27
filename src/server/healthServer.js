import { createServer } from 'node:http';
import QRCode from 'qrcode';
import { lastUpsertState } from '../state/lastUpsert.js';
import { pairingQrState } from '../state/pairingQr.js';

const pairingQrPage = [
  '<!doctype html>',
  '<html lang="pt-BR"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">',
  '<title>Parear WhatsApp</title>',
  '<style>body{font:16px system-ui,sans-serif;text-align:center;margin:2rem;color:#222}img{width:min(92vw,512px);image-rendering:pixelated}#status{color:#555}</style>',
  '<h1>Parear WhatsApp</h1><p id="status">Carregando QR...</p><img id="qr" alt="QR de pareamento" hidden>',
  "<script>(()=>{const token=decodeURIComponent(location.hash.slice(1));history.replaceState(null,'',location.pathname);const status=document.getElementById('status');const img=document.getElementById('qr');let imageUrl='';if(!token){status.textContent='Link de pareamento ausente.';return}async function refresh(){try{const response=await fetch('/debug/pairing-qr.png?t='+Date.now(),{headers:{Authorization:'Bearer '+token},cache:'no-store'});if(!response.ok)throw new Error('indisponível');const nextUrl=URL.createObjectURL(await response.blob());const previousUrl=imageUrl;imageUrl=nextUrl;img.src=nextUrl;img.hidden=false;status.textContent='QR atualizado automaticamente. No WhatsApp, abra Dispositivos conectados e escaneie.';if(previousUrl)URL.revokeObjectURL(previousUrl)}catch{if(!imageUrl)status.textContent='Aguardando o QR. A página tentará novamente automaticamente.'}}refresh();setInterval(refresh,4000)})()</script>",
  '</html>',
].join('');

export function startHealthServer({ port, bindAddress = '0.0.0.0', token = '', pairingQrToken = '', initialStatus = 'starting' }) {
  let whatsappStatus = initialStatus;

  function isAuthorized(request) {
    if (!token) return true;
    const auth = request.headers.authorization || '';
    return auth === `Bearer ${token}`;
  }

  const server = createServer((request, response) => {
    const path = request.url?.split('?')[0];
    if (request.method === 'GET' && path === '/pairing-qr') {
      response.writeHead(200, {
        'content-type': 'text/html; charset=utf-8',
        'cache-control': 'no-store',
        'referrer-policy': 'no-referrer',
      });
      response.end(pairingQrPage);
      return;
    }

    if (request.method === 'GET' && path === '/debug/pairing-qr.png') {
      if (!pairingQrToken || request.headers.authorization !== 'Bearer ' + pairingQrToken) {
        response.writeHead(401, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
        response.end(JSON.stringify({ error: 'Unauthorized' }));
        return;
      }
      if (!pairingQrState.value) {
        response.writeHead(404, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
        response.end(JSON.stringify({ error: 'No active pairing QR' }));
        return;
      }
      QRCode.toBuffer(pairingQrState.value, { errorCorrectionLevel: 'M', margin: 2, width: 512 }, (error, image) => {
        if (error) {
          response.writeHead(500, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
          response.end(JSON.stringify({ error: 'Could not render pairing QR' }));
          return;
        }
        response.writeHead(200, {
          'content-type': 'image/png',
          'cache-control': 'no-store, private',
          'x-content-type-options': 'nosniff',
        });
        response.end(image);
      });
      return;
    }

    if (!isAuthorized(request)) {
      response.writeHead(401, { 'content-type': 'application/json; charset=utf-8' });
      response.end(JSON.stringify({ error: 'Unauthorized' }));
      return;
    }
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
