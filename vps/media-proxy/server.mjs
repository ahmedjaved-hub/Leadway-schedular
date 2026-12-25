import { createServer } from 'node:http';
import { pathToFileURL } from 'node:url';
import { verifyProxyToken } from './verify.mjs';
import { streamDriveFileFromSupabase } from './drive-stream.mjs';

function sendJson(res, statusCode, body) {
  const payload = JSON.stringify(body);
  res.writeHead(statusCode, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(payload),
    'cache-control': 'no-store',
  });
  res.end(payload);
}

export function createMediaProxyServer({ secret, streamDriveFile = streamDriveFileFromSupabase }) {
  return createServer(async (req, res) => {
    const reqUrl = new URL(req.url ?? '/', 'http://localhost');

    if (
      req.method === 'GET' &&
      (reqUrl.pathname === '/media/health' || reqUrl.pathname === '/health')
    ) {
      return sendJson(res, 200, {
        ok: true,
        service: 'leadway-media-proxy',
        timestamp: new Date().toISOString(),
      });
    }

    if ((req.method === 'GET' || req.method === 'HEAD') && reqUrl.pathname === '/media/stream') {
      const fileId = reqUrl.searchParams.get('fileId') ?? '';
      const token = reqUrl.searchParams.get('token') ?? '';

      const verification = verifyProxyToken(token, fileId, secret);
      if (!verification.ok) {
        return sendJson(res, 401, {
          ok: false,
          error: verification.reason,
        });
      }

      try {
        const rangeHeader =
          typeof req.headers.range === 'string' ? req.headers.range : undefined;
        const result = await streamDriveFile({
          fileId: verification.payload.fileId,
          accountId: verification.payload.accountId,
          purpose: verification.payload.purpose,
          fileName: verification.payload.fileName,
          rangeHeader,
        });

        const headers = {
          'content-type': result.contentType || 'application/octet-stream',
          'accept-ranges': 'bytes',
          'cache-control': 'private, no-store',
        };
        if (typeof result.contentLength === 'number' && Number.isFinite(result.contentLength)) {
          headers['content-length'] = String(result.contentLength);
        }
        if (result.contentRange) {
          headers['content-range'] = result.contentRange;
        }
        if (verification.payload.purpose === 'download') {
          const safeName = String(
            verification.payload.fileName || result.fileName || fileId,
          ).replace(/["\\\r\n]/g, '_');
          headers['content-disposition'] = `attachment; filename="${safeName}"`;
        }

        res.writeHead(result.status, headers);
        if (req.method === 'HEAD') {
          result.stream.destroy();
          return res.end();
        }

        res.on('close', () => {
          if (!res.writableEnded) result.stream.destroy();
        });
        result.stream.on('error', () => {
          if (!res.headersSent) {
            sendJson(res, 502, { ok: false, error: 'Upstream stream error' });
          } else {
            res.destroy();
          }
        });
        result.stream.pipe(res);
        return;
      } catch (err) {
        console.error('[leadway-media-proxy] stream error:', err instanceof Error ? err.message : 'unknown');
        return sendJson(res, 502, { ok: false, error: 'Failed to stream Google Drive media' });
      }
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
