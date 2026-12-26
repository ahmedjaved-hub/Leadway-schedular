import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Server } from 'node:http';
import { encryptToken } from '@/lib/security/crypto';
import { signN8nWebhook } from '@/lib/security/hmac';
import { createMediaProxyServer } from '../vps/media-proxy/server.mjs';
import { uploadDriveVideoToYouTube } from '../vps/media-proxy/youtube-upload.mjs';

const PROXY_SECRET = 'shared-media-proxy-secret-32-chars!!';
const WEBHOOK_SECRET = 'shared-n8n-webhook-secret-32-chars!!';
let server: Server;
let baseUrl: string;

beforeAll(async () => {
  server = createMediaProxyServer({
    secret: PROXY_SECRET,
    webhookSecret: WEBHOOK_SECRET,
    uploadToYouTube: async ({ title }) => ({
      ok: true,
      videoId: 'yt_mock_123',
      publishedUrl: 'https://youtu.be/yt_mock_123',
      title,
    }),
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  if (!addr || typeof addr === 'string') throw new Error('Unexpected address');
  baseUrl = `http://127.0.0.1:${addr.port}`;
});

afterAll(async () => {
  await new Promise<void>((resolve, reject) =>
    server.close((err) => (err ? reject(err) : resolve())),
  );
});

describe('leadway-media-proxy YouTube streaming upload', () => {
  it('rejects unsigned, tampered, or expired (>300s) POST /media/internal/youtube-upload with 401', async () => {
    const body = JSON.stringify({
      driveFileId: 'drive-1',
      youtubeAccountId: 'yt-acc-1',
      title: 'Test Video',
    });

    const noSig = await fetch(`${baseUrl}/media/internal/youtube-upload`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body,
    });
    expect(noSig.status).toBe(401);

    const oldTs = Math.floor(Date.now() / 1000) - 400;
    const oldSig = signN8nWebhook(body, oldTs, WEBHOOK_SECRET);
    const expired = await fetch(`${baseUrl}/media/internal/youtube-upload`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-leadway-timestamp': String(oldTs),
        'x-leadway-signature': oldSig,
      },
      body,
    });
    expect(expired.status).toBe(401);

    const nowTs = Math.floor(Date.now() / 1000);
    const tamperedSig = await fetch(`${baseUrl}/media/internal/youtube-upload`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-leadway-timestamp': String(nowTs),
        'x-leadway-signature': '0'.repeat(64),
      },
      body,
    });
    expect(tamperedSig.status).toBe(401);

    const validSig = signN8nWebhook(body, nowTs, WEBHOOK_SECRET);
    const okRes = await fetch(`${baseUrl}/media/internal/youtube-upload`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-leadway-timestamp': String(nowTs),
        'x-leadway-signature': validSig,
      },
      body,
    });
    expect(okRes.status).toBe(200);
    const data = (await okRes.json()) as { ok: boolean; videoId: string; publishedUrl: string };
    expect(data).toMatchObject({
      ok: true,
      videoId: 'yt_mock_123',
      publishedUrl: 'https://youtu.be/yt_mock_123',
    });
  });

  it('classifies YouTube 403 quotaExceeded as quota (not auth) and tags Drive auth errors with errorSource=google_drive', async () => {
    const keyHex = '0123456789abcdef'.repeat(4);
    const encDrive = encryptToken('drive-token', keyHex);
    const encYt = encryptToken('yt-token', keyHex);

    const quotaFetch = async (url: string | URL | Request, init?: RequestInit) => {
      const u = String(url);
      if (u.includes('/rpc/get_social_account_token')) {
        const parsed = JSON.parse(String(init?.body)) as { p_social_account_id: string };
        const tok = parsed.p_social_account_id === 'yt-acc-1' ? encYt : encDrive;
        return new Response(JSON.stringify([{ encrypted_access_token: tok, encrypted_refresh_token: null }]), { status: 200 });
      }
      if (u.includes('drive/v3/files/drive-1?fields=')) {
        return new Response(JSON.stringify({ id: 'drive-1', name: 'demo.mp4', mimeType: 'video/mp4', size: '12' }), { status: 200 });
      }
      if (u.includes('upload/youtube/v3/videos?uploadType=resumable')) {
        return new Response(
          JSON.stringify({ error: { code: 403, message: 'Quota exceeded', errors: [{ reason: 'quotaExceeded' }] } }),
          { status: 403 },
        );
      }
      return new Response('', { status: 404 });
    };

    try {
      await uploadDriveVideoToYouTube({
        driveFileId: 'drive-1',
        driveAccountId: 'drive-acc-1',
        youtubeAccountId: 'yt-acc-1',
        title: 'Quota Test',
        env: {
          SUPABASE_URL: 'https://proj.supabase.co',
          SUPABASE_SERVICE_ROLE_KEY: 'srv-key',
          TOKEN_ENCRYPTION_KEY: keyHex,
        },
        fetchImpl: quotaFetch as typeof fetch,
      });
      throw new Error('Expected quota error');
    } catch (err) {
      const e = err as { errorType?: string; errorSource?: string };
      expect(e.errorType).toBe('quota');
      expect(e.errorSource).toBe('youtube');
    }

    // Drive 401 should tag errorSource: 'google_drive' so YouTube channel is NOT revoked
    const driveAuthFetch = async (url: string | URL | Request) => {
      const u = String(url);
      if (u.includes('/rpc/get_social_account_token')) {
        return new Response(JSON.stringify([{ encrypted_access_token: encDrive, encrypted_refresh_token: null }]), { status: 200 });
      }
      return new Response('unauthorized', { status: 401 });
    };

    try {
      await uploadDriveVideoToYouTube({
        driveFileId: 'drive-1',
        driveAccountId: 'drive-acc-1',
        youtubeAccountId: 'yt-acc-1',
        title: 'Drive Auth Test',
        env: {
          SUPABASE_URL: 'https://proj.supabase.co',
          SUPABASE_SERVICE_ROLE_KEY: 'srv-key',
          TOKEN_ENCRYPTION_KEY: keyHex,
        },
        fetchImpl: driveAuthFetch as typeof fetch,
      });
      throw new Error('Expected drive auth error');
    } catch (err) {
      const e = err as { errorType?: string; errorSource?: string };
      expect(e.errorType).toBe('auth');
      expect(e.errorSource).toBe('google_drive');
    }
  });

  it('streams Drive bytes into YouTube resumable upload URI and returns publishedUrl', async () => {
    const keyHex = '0123456789abcdef'.repeat(4);
    const encDrive = encryptToken('drive-token', keyHex);
    const encYt = encryptToken('yt-token', keyHex);
    let uploadedMethod = '';
    let uploadedLen = '';

    const fakeFetch = async (url: string | URL | Request, init?: RequestInit) => {
      const u = String(url);
      if (u.includes('/rpc/get_social_account_token')) {
        const parsed = JSON.parse(String(init?.body)) as { p_social_account_id: string };
        const tok = parsed.p_social_account_id === 'yt-acc-1' ? encYt : encDrive;
        return new Response(
          JSON.stringify([{ encrypted_access_token: tok, encrypted_refresh_token: null }]),
          { status: 200 },
        );
      }
      if (u.includes('drive/v3/files/drive-1?fields=')) {
        return new Response(
          JSON.stringify({ id: 'drive-1', name: 'demo.mp4', mimeType: 'video/mp4', size: '12' }),
          { status: 200 },
        );
      }
      if (u.includes('upload/youtube/v3/videos?uploadType=resumable')) {
        return new Response(null, {
          status: 200,
          headers: {
            Location: 'https://www.googleapis.com/upload/youtube/v3/videos?upload_id=yt_sess_1',
          },
        });
      }
      if (u.includes('drive/v3/files/drive-1?alt=media')) {
        return new Response('fake-mp4-bin', {
          status: 200,
          headers: { 'content-type': 'video/mp4', 'content-length': '12' },
        });
      }
      if (u.includes('upload_id=yt_sess_1')) {
        uploadedMethod = init?.method ?? '';
        uploadedLen = new Headers(init?.headers).get('content-length') ?? '';
        return new Response(JSON.stringify({ id: 'dQw4w9WgXcQ' }), { status: 200 });
      }
      return new Response('', { status: 404 });
    };

    const res = await uploadDriveVideoToYouTube({
      driveFileId: 'drive-1',
      driveAccountId: 'drive-acc-1',
      youtubeAccountId: 'yt-acc-1',
      title: 'Leadway Demo',
      description: 'Automated upload',
      tags: ['leadway'],
      categoryId: '28',
      privacyStatus: 'unlisted',
      env: {
        SUPABASE_URL: 'https://proj.supabase.co',
        SUPABASE_SERVICE_ROLE_KEY: 'srv-key',
        TOKEN_ENCRYPTION_KEY: keyHex,
        GOOGLE_CLIENT_ID: 'cid',
        GOOGLE_CLIENT_SECRET: 'csec',
      },
      fetchImpl: fakeFetch as typeof fetch,
    });

    expect(uploadedMethod).toBe('PUT');
    expect(uploadedLen).toBe('12');
    expect(res).toEqual({
      ok: true,
      videoId: 'dQw4w9WgXcQ',
      publishedUrl: 'https://youtu.be/dQw4w9WgXcQ',
    });
  });
});
