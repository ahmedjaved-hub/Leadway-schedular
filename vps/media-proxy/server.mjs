import { createServer } from 'node:http';
import { pathToFileURL } from 'node:url';
import { verifyProxyToken, verifyWebhookSignature } from './verify.mjs';
import { streamDriveFileFromSupabase } from './drive-stream.mjs';
import { uploadDriveVideoToYouTube } from './youtube-upload.mjs';
import { publishToFacebookPage } from './facebook-publish.mjs';
import { publishToInstagram } from './instagram-publish.mjs';
import { syncUnifiedInbox } from './inbox-sync.mjs';
import { sendInboxReply } from './inbox-reply.mjs';
import { processMetaInboxWebhook } from './inbox-webhook.mjs';
import { collectAnalyticsSnapshots } from './analytics-collect.mjs';
import { scrubLogText } from './meta-auth.mjs';

const MAX_JSON_BODY_BYTES = 64 * 1024;

function sendJson(res, statusCode, body) {
  const payload = JSON.stringify(body);
  res.writeHead(statusCode, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(payload),
    'cache-control': 'no-store',
  });
  res.end(payload);
}

function readBodyText(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_JSON_BODY_BYTES) {
        reject(new Error('Request body too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

async function handleInternalPost(req, res, { webhookSecret, defaultSource, logTag, handler }) {
  let rawBody = '';
  try {
    rawBody = await readBodyText(req);
  } catch {
    return sendJson(res, 400, { ok: false, error: 'Invalid request body' });
  }

  const tsHeader = req.headers['x-leadway-timestamp'];
  const sigHeader = req.headers['x-leadway-signature'];
  const authorized = verifyWebhookSignature({
    body: rawBody,
    timestampHeader: typeof tsHeader === 'string' ? tsHeader : null,
    signatureHeader: typeof sigHeader === 'string' ? sigHeader : null,
    secret: webhookSecret,
  });
  if (!authorized) {
    return sendJson(res, 401, {
      ok: false,
      errorType: 'permanent',
      errorSource: 'proxy',
      error: 'Unauthorized signature',
    });
  }

  let payload;
  try {
    payload = JSON.parse(rawBody);
  } catch {
    return sendJson(res, 400, { ok: false, error: 'Malformed JSON body' });
  }
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return sendJson(res, 400, { ok: false, error: 'JSON object payload required' });
  }

  try {
    const result = await handler(payload);
    return sendJson(res, 200, result);
  } catch (err) {
    const errorType = err && typeof err === 'object' && 'errorType' in err ? err.errorType : 'transient';
    const errorSource = err && typeof err === 'object' && 'errorSource' in err ? err.errorSource : defaultSource;
    const message = scrubLogText(err instanceof Error ? err.message : `${logTag} failed`);
    console.error(`[leadway-media-proxy] ${logTag} error:`, message);
    const status =
      errorType === 'auth'
        ? 401
        : errorType === 'rate_limit' || errorType === 'quota'
          ? 429
          : errorType === 'permanent'
            ? 400
            : 502;
    return sendJson(res, status, { ok: false, errorType, errorSource, error: message });
  }
}

export function createMediaProxyServer({
  secret,
  webhookSecret = process.env.N8N_WEBHOOK_SECRET ?? '',
  streamDriveFile = streamDriveFileFromSupabase,
  uploadToYouTube = uploadDriveVideoToYouTube,
  publishFacebook = publishToFacebookPage,
  publishInstagram = publishToInstagram,
  syncInbox = syncUnifiedInbox,
  replyInbox = sendInboxReply,
  handleInboxWebhook = processMetaInboxWebhook,
  collectAnalytics = collectAnalyticsSnapshots,
}) {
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
        console.error('[leadway-media-proxy] stream error:', scrubLogText(err instanceof Error ? err.message : 'unknown'));
        return sendJson(res, 502, { ok: false, error: 'Failed to stream Google Drive media' });
      }
    }

    if (req.method === 'POST' && reqUrl.pathname === '/media/internal/youtube-upload') {
      return handleInternalPost(req, res, {
        webhookSecret,
        defaultSource: 'youtube',
        logTag: 'youtube-upload',
        handler: (payload) =>
          uploadToYouTube({
            driveFileId: payload.driveFileId,
            driveAccountId: payload.driveAccountId,
            youtubeAccountId: payload.youtubeAccountId,
            title: payload.title,
            description: payload.description,
            tags: payload.tags,
            categoryId: payload.categoryId,
            privacyStatus: payload.privacyStatus,
          }),
      });
    }

    if (req.method === 'POST' && reqUrl.pathname === '/media/internal/facebook-publish') {
      return handleInternalPost(req, res, {
        webhookSecret,
        defaultSource: 'facebook',
        logTag: 'facebook-publish',
        handler: (payload) =>
          publishFacebook({
            facebookAccountId: payload.facebookAccountId,
            driveAccountId: payload.driveAccountId,
            caption: payload.caption,
            title: payload.title,
            linkUrl: payload.linkUrl,
            driveFileId: payload.driveFileId,
          }),
      });
    }

    if (req.method === 'POST' && reqUrl.pathname === '/media/internal/instagram-publish') {
      return handleInternalPost(req, res, {
        webhookSecret,
        defaultSource: 'instagram',
        logTag: 'instagram-publish',
        handler: (payload) =>
          publishInstagram({
            instagramAccountId: payload.instagramAccountId,
            driveAccountId: payload.driveAccountId,
            mediaKind: payload.mediaKind,
            caption: payload.caption,
            hashtags: payload.hashtags,
            driveFileId: payload.driveFileId,
            carouselDriveFileIds: payload.carouselDriveFileIds,
          }),
      });
    }

    if (req.method === 'POST' && reqUrl.pathname === '/media/internal/inbox-sync') {
      return handleInternalPost(req, res, {
        webhookSecret,
        defaultSource: 'inbox',
        logTag: 'inbox-sync',
        handler: (payload) =>
          syncInbox({
            accountId: payload.accountId,
            platform: payload.platform,
            userId: payload.userId,
          }),
      });
    }

    if (req.method === 'POST' && reqUrl.pathname === '/media/internal/inbox-reply') {
      return handleInternalPost(req, res, {
        webhookSecret,
        defaultSource: 'inbox',
        logTag: 'inbox-reply',
        handler: (payload) =>
          replyInbox({
            conversationId: payload.conversationId,
            userId: payload.userId,
            messageText: payload.messageText,
          }),
      });
    }

    if (req.method === 'POST' && reqUrl.pathname === '/media/internal/inbox-webhook') {
      return handleInternalPost(req, res, {
        webhookSecret,
        defaultSource: 'meta_webhook',
        logTag: 'inbox-webhook',
        handler: (payload) =>
          handleInboxWebhook({
            webhookEventId: payload.webhookEventId,
            platform: payload.platform,
            eventType: payload.eventType,
            event: payload.event,
          }),
      });
    }

    if (req.method === 'POST' && reqUrl.pathname === '/media/internal/analytics-collect') {
      return handleInternalPost(req, res, {
        webhookSecret,
        defaultSource: 'analytics',
        logTag: 'analytics-collect',
        handler: (payload) =>
          collectAnalytics({
            userId: payload.userId,
            accountId: payload.accountId,
            platform: payload.platform,
            dateRange: payload.dateRange,
          }),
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
