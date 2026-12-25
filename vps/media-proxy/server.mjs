import { createServer } from 'node:http';
import { pathToFileURL } from 'node:url';
import { verifyProxyToken } from './verify.mjs';

function sendJson(res, statusCode, body) {
  const payload = JSON.stringify(body);
  res.writeHead(statusCode, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(payload),
    'cache-control': 'no-store',
  });
  res.end(payload);
}

export function createMediaProxyServer({ secret }) {
  return createServer((req, res) => {
    const reqUrl = new URL(req.url ?? '/', 'http://localhost');

    if (req.method === 'GET' && (reqUrl.pathname === '/media/health' || reqUrl.pathname === '/health')) {
      return sendJson(res, 200, {
        ok: true,
        service: 'leadway-media-proxy',
        timestamp: new Date().toISOString(),
      });
    }

    if (req.method === 'GET' && reqUrl.pathname === '/media/stream') {
      const fileId = reqUrl.searchParams.get('fileId') ?? '';
      const token = reqUrl.searchParams.get('token') ?? '';

      const verification = verifyProxyToken(token, fileId, secret);
      if (!verification.ok) {
        return sendJson(res, 401, {
          ok: false,
          error: verification.reason,
        });
      }

      return sendJson(res, 501, {
        ok: false,
        message: 'Drive streaming activates in Phase 2',
        fileId: verification.payload.fileId,
        purpose: verification.payload.purpose,
      });
    }

    return sendJson(res, 404, { ok: false, error: 'Not found' });
  });
}

const isMain =
  process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;

if (isMain) {
  const secret = process.env.MEDIA_PROXY_SECRET ?? '';
  if (secret.length < 24) {
    console.error('[leadway-media-proxy] MEDIA_PROXY_SECRET must be set (>= 24 chars)');
    process.exit(1);
  }
  const port = Number.parseInt(process.env.PORT ?? '4000', 10);
  const server = createMediaProxyServer({ secret });
  server.listen(port, '0.0.0.0', () => {
    console.log(`[leadway-media-proxy] listening on :${port}`);
  });
}
