import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Server } from 'node:http';
import { encryptToken } from '@/lib/security/crypto';
import { signN8nWebhook } from '@/lib/security/hmac';
import {
  clearRevokedProxyTokens,
  revokeProxyToken,
  signProxyToken,
  verifyProxyToken,
} from '../vps/media-proxy/verify.mjs';
import {
  classifyMetaError,
  DEFAULT_META_GRAPH_VERSION,
  getMetaGraphVersion,
} from '../vps/media-proxy/meta-auth.mjs';
import { publishToFacebookPage } from '../vps/media-proxy/facebook-publish.mjs';
import { publishToInstagram } from '../vps/media-proxy/instagram-publish.mjs';
import { createMediaProxyServer } from '../vps/media-proxy/server.mjs';

const PROXY_SECRET = 'shared-media-proxy-secret-32-chars!!';
const WEBHOOK_SECRET = 'shared-n8n-webhook-secret-32-chars!!';
const KEY_HEX = '0123456789abcdef'.repeat(4);

const BASE_ENV = {
  SUPABASE_URL: 'https://proj.supabase.co',
  SUPABASE_SERVICE_ROLE_KEY: 'srv-key',
  TOKEN_ENCRYPTION_KEY: KEY_HEX,
  MEDIA_PROXY_PUBLIC_URL: 'https://media.leadway.example',
  MEDIA_PROXY_SECRET: PROXY_SECRET,
  META_GRAPH_API_VERSION: 'v25.0',
};

function extractStreamToken(urlStr: string): { fileId: string; token: string } {
  const u = new URL(urlStr);
  return {
    fileId: u.searchParams.get('fileId') ?? '',
    token: u.searchParams.get('token') ?? '',
  };
}

describe('revocable proxy tokens (verify.mjs)', () => {
  beforeEach(() => {
    clearRevokedProxyTokens();
  });

  it('signs a valid token with jti and immediately rejects it once revoked before expiry', () => {
    const nowSec = 1_750_000_000;
    const signed = signProxyToken({
      fileId: 'drive-file-1',
      purpose: 'ig_publish',
      secret: PROXY_SECRET,
      ttlSeconds: 1800,
      accountId: 'drive-acc-1',
      nowSec,
    });

    expect(signed.jti).toBeTruthy();
    expect(signed.exp).toBe(nowSec + 1800);

    const beforeRevoke = verifyProxyToken(signed.token, 'drive-file-1', PROXY_SECRET, nowSec + 10);
    expect(beforeRevoke.ok).toBe(true);
    if (beforeRevoke.ok) {
      expect(beforeRevoke.payload.jti).toBe(signed.jti);
      expect(beforeRevoke.payload.accountId).toBe('drive-acc-1');
    }

    revokeProxyToken(signed.jti, signed.exp);

    const afterRevoke = verifyProxyToken(signed.token, 'drive-file-1', PROXY_SECRET, nowSec + 15);
    expect(afterRevoke).toEqual({ ok: false, reason: 'Token revoked' });
  });
});

describe('Meta Graph API helpers (meta-auth.mjs)', () => {
  it('defaults Graph API version to v25.0 and validates env override', () => {
    expect(DEFAULT_META_GRAPH_VERSION).toBe('v25.0');
    expect(getMetaGraphVersion({})).toBe('v25.0');
    expect(getMetaGraphVersion({ META_GRAPH_API_VERSION: 'invalid' })).toBe('v25.0');
    expect(getMetaGraphVersion({ META_GRAPH_API_VERSION: 'v26.0' })).toBe('v26.0');
  });

  it('classifies Meta Graph API errors accurately', () => {
    expect(classifyMetaError(400, { error: { code: 190, message: 'Expired token' } })).toBe('auth');
    expect(classifyMetaError(401, {})).toBe('auth');
    for (const code of [4, 17, 32, 613, 80004]) {
      expect(classifyMetaError(400, { error: { code } })).toBe('rate_limit');
    }
    expect(classifyMetaError(429, {})).toBe('rate_limit');
    expect(classifyMetaError(400, { error: { code: 2, is_transient: true } })).toBe('transient');
    expect(classifyMetaError(500, { error: { code: 1 } })).toBe('transient');
    expect(classifyMetaError(400, { error: { code: 100, message: 'Invalid parameter' } })).toBe('permanent');
  });
});

describe('publishToFacebookPage', () => {
  beforeEach(() => {
    clearRevokedProxyTokens();
  });

  function makeFacebookFetch(handlers: {
    driveMeta?: { mimeType: string; size: string };
    graphHandler: (url: string, init?: RequestInit) => Response | Promise<Response>;
  }) {
    const encPage = encryptToken('fb-page-token', KEY_HEX);
    const encDrive = encryptToken('drive-token', KEY_HEX);

    return async (url: string | URL | Request, init?: RequestInit) => {
      const u = String(url);
      if (u.includes('/rest/v1/social_accounts?id=eq.fb-acc-1&platform=eq.facebook')) {
        return new Response(
          JSON.stringify([
            {
              id: 'fb-acc-1',
              platform: 'facebook',
              platform_account_id: 'page_123',
              account_name: 'Leadway Page',
              connection_status: 'connected',
            },
          ]),
          { status: 200 },
        );
      }
      if (u.includes('/rpc/get_social_account_token')) {
        const parsed = JSON.parse(String(init?.body)) as { p_social_account_id: string };
        const tok = parsed.p_social_account_id === 'fb-acc-1' ? encPage : encDrive;
        return new Response(
          JSON.stringify([{ encrypted_access_token: tok, encrypted_refresh_token: null }]),
          { status: 200 },
        );
      }
      if (u.includes('googleapis.com/drive/v3/files/')) {
        return new Response(
          JSON.stringify({
            id: 'drive-file-fb',
            name: 'asset',
            mimeType: handlers.driveMeta?.mimeType ?? 'image/jpeg',
            size: handlers.driveMeta?.size ?? '1024',
          }),
          { status: 200 },
        );
      }
      return handlers.graphHandler(u, init);
    };
  }

  it('publishes text and link posts to /{pageId}/feed', async () => {
    const calls: Array<{ url: string; body: Record<string, unknown>; auth: string | null }> = [];
    const fakeFetch = makeFacebookFetch({
      graphHandler: (url, init) => {
        calls.push({
          url,
          body: JSON.parse(String(init?.body)) as Record<string, unknown>,
          auth: new Headers(init?.headers).get('authorization'),
        });
        return new Response(JSON.stringify({ id: 'page_123_post_1' }), { status: 200 });
      },
    });

    const textRes = await publishToFacebookPage({
      facebookAccountId: 'fb-acc-1',
      caption: 'Hello Leadway!',
      env: BASE_ENV,
      fetchImpl: fakeFetch as typeof fetch,
    });
    expect(textRes).toEqual({
      ok: true,
      postId: 'page_123_post_1',
      publishedUrl: 'https://www.facebook.com/page_123_post_1',
    });
    expect(calls[0].url).toBe('https://graph.facebook.com/v25.0/page_123/feed');
    expect(calls[0].auth).toBe('Bearer fb-page-token');
    expect(calls[0].body).toEqual({ message: 'Hello Leadway!' });

    const linkRes = await publishToFacebookPage({
      facebookAccountId: 'fb-acc-1',
      caption: 'Check this out',
      linkUrl: 'https://leadway.example/blog',
      env: BASE_ENV,
      fetchImpl: fakeFetch as typeof fetch,
    });
    expect(linkRes.ok).toBe(true);
    expect(calls[1].body).toEqual({
      message: 'Check this out',
      link: 'https://leadway.example/blog',
    });
  });

  it('publishes photo posts via /{pageId}/photos and revokes signed proxy token afterwards', async () => {
    let mintedUrl = '';
    let wasValidDuringCall = false;

    const fakeFetch = makeFacebookFetch({
      driveMeta: { mimeType: 'image/jpeg', size: '2048' },
      graphHandler: (url, init) => {
        expect(url).toBe('https://graph.facebook.com/v25.0/page_123/photos');
        const body = JSON.parse(String(init?.body)) as { url: string; message?: string; published: boolean };
        mintedUrl = body.url;
        const { fileId, token } = extractStreamToken(mintedUrl);
        wasValidDuringCall = verifyProxyToken(token, fileId, PROXY_SECRET).ok;
        expect(body.published).toBe(true);
        expect(body.message).toBe('Photo caption');
        return new Response(JSON.stringify({ id: 'photo_1', post_id: 'page_123_photo_post' }), { status: 200 });
      },
    });

    const res = await publishToFacebookPage({
      facebookAccountId: 'fb-acc-1',
      driveAccountId: 'drive-acc-1',
      driveFileId: 'drive-file-fb',
      caption: 'Photo caption',
      env: BASE_ENV,
      fetchImpl: fakeFetch as typeof fetch,
    });

    expect(wasValidDuringCall).toBe(true);
    expect(res).toEqual({
      ok: true,
      postId: 'page_123_photo_post',
      publishedUrl: 'https://www.facebook.com/page_123_photo_post',
    });

    const { fileId, token } = extractStreamToken(mintedUrl);
    expect(verifyProxyToken(token, fileId, PROXY_SECRET)).toEqual({ ok: false, reason: 'Token revoked' });
  });

  it('publishes video posts via graph-video.facebook.com form-urlencoded, polls uploading_phase while token stays valid, and revokes afterwards', async () => {
    let mintedUrl = '';
    let capturedForm = new URLSearchParams();
    let capturedContentType = '';
    let pollCount = 0;
    let tokenValidDuringUploadPhase = false;

    const fakeFetch = makeFacebookFetch({
      driveMeta: { mimeType: 'video/mp4', size: '50000' },
      graphHandler: (url, init) => {
        if (url === 'https://graph-video.facebook.com/v25.0/page_123/videos') {
          capturedContentType = String((init?.headers as Record<string, string>)?.['content-type'] ?? '');
          capturedForm = new URLSearchParams(String(init?.body));
          mintedUrl = String(capturedForm.get('file_url') ?? '');
          return new Response(JSON.stringify({ id: 'vid_999' }), { status: 200 });
        }
        if (url === 'https://graph.facebook.com/v25.0/vid_999?fields=status') {
          pollCount += 1;
          const { fileId, token } = extractStreamToken(mintedUrl);
          if (pollCount === 1) {
            tokenValidDuringUploadPhase = verifyProxyToken(token, fileId, PROXY_SECRET).ok;
            return new Response(
              JSON.stringify({ status: { uploading_phase: { status: 'in_progress' } } }),
              { status: 200 },
            );
          }
          return new Response(
            JSON.stringify({ status: { uploading_phase: { status: 'complete' } } }),
            { status: 200 },
          );
        }
        return new Response('Not found', { status: 404 });
      },
    });

    const res = await publishToFacebookPage({
      facebookAccountId: 'fb-acc-1',
      driveAccountId: 'drive-acc-1',
      driveFileId: 'drive-file-fb',
      title: 'Launch Video',
      caption: 'Video description',
      env: BASE_ENV,
      fetchImpl: fakeFetch as typeof fetch,
      pollIntervalMs: 0,
    });

    expect(capturedContentType).toBe('application/x-www-form-urlencoded');
    expect(capturedForm?.get('description')).toBe('Video description');
    expect(capturedForm?.get('title')).toBe('Launch Video');
    expect(pollCount).toBe(2);
    expect(tokenValidDuringUploadPhase).toBe(true);
    expect(res).toEqual({
      ok: true,
      postId: 'vid_999',
      publishedUrl: 'https://www.facebook.com/page_123/videos/vid_999',
    });

    const { fileId, token } = extractStreamToken(mintedUrl);
    expect(verifyProxyToken(token, fileId, PROXY_SECRET)).toEqual({ ok: false, reason: 'Token revoked' });
  });

  it('classifies Meta code 190 as auth error with errorSource=facebook and still revokes token', async () => {
    let mintedUrl = '';
    const fakeFetch = makeFacebookFetch({
      driveMeta: { mimeType: 'image/jpeg', size: '2048' },
      graphHandler: (_url, init) => {
        const body = JSON.parse(String(init?.body)) as { url: string };
        mintedUrl = body.url;
        return new Response(
          JSON.stringify({ error: { code: 190, message: 'Error validating access token' } }),
          { status: 400 },
        );
      },
    });

    try {
      await publishToFacebookPage({
        facebookAccountId: 'fb-acc-1',
        driveAccountId: 'drive-acc-1',
        driveFileId: 'drive-file-fb',
        caption: 'Will fail',
        env: BASE_ENV,
        fetchImpl: fakeFetch as typeof fetch,
      });
      throw new Error('Expected Meta 190 auth error');
    } catch (err) {
      const e = err as { errorType?: string; errorSource?: string };
      expect(e.errorType).toBe('auth');
      expect(e.errorSource).toBe('facebook');
    }

    const { fileId, token } = extractStreamToken(mintedUrl);
    expect(verifyProxyToken(token, fileId, PROXY_SECRET)).toEqual({ ok: false, reason: 'Token revoked' });
  });
});

describe('publishToInstagram', () => {
  beforeEach(() => {
    clearRevokedProxyTokens();
  });

  function makeIgFetch(handlers: {
    driveFiles: Record<string, { mimeType: string; size: string }>;
    graphHandler: (url: string, init?: RequestInit) => Response | Promise<Response>;
  }) {
    const encIg = encryptToken('ig-user-token', KEY_HEX);
    const encDrive = encryptToken('drive-token', KEY_HEX);

    return async (url: string | URL | Request, init?: RequestInit) => {
      const u = String(url);
      if (u.includes('/rest/v1/social_accounts?id=eq.ig-acc-1&platform=eq.instagram')) {
        return new Response(
          JSON.stringify([
            {
              id: 'ig-acc-1',
              platform: 'instagram',
              platform_account_id: 'ig_user_777',
              account_name: 'leadway_ig',
              connection_status: 'connected',
            },
          ]),
          { status: 200 },
        );
      }
      if (u.includes('/rpc/get_social_account_token')) {
        const parsed = JSON.parse(String(init?.body)) as { p_social_account_id: string };
        const tok = parsed.p_social_account_id === 'ig-acc-1' ? encIg : encDrive;
        return new Response(
          JSON.stringify([{ encrypted_access_token: tok, encrypted_refresh_token: null }]),
          { status: 200 },
        );
      }
      const driveMatch = u.match(/googleapis\.com\/drive\/v3\/files\/([^?]+)/);
      if (driveMatch) {
        const fid = decodeURIComponent(driveMatch[1]);
        const meta = handlers.driveFiles[fid];
        if (!meta) return new Response('not found', { status: 404 });
        return new Response(
          JSON.stringify({ id: fid, name: fid, mimeType: meta.mimeType, size: meta.size }),
          { status: 200 },
        );
      }
      return handlers.graphHandler(u, init);
    };
  }

  it('publishes a JPEG image, fetches permalink, and revokes signed proxy token', async () => {
    let mintedUrl = '';
    const fakeFetch = makeIgFetch({
      driveFiles: { 'img-1': { mimeType: 'image/jpeg', size: '102400' } },
      graphHandler: (url, init) => {
        if (url.endsWith('/ig_user_777/media')) {
          const body = JSON.parse(String(init?.body)) as { image_url: string; caption?: string };
          mintedUrl = body.image_url;
          expect(body.caption).toBe('Hello IG\n\n#leadway');
          return new Response(JSON.stringify({ id: 'cont_img_1' }), { status: 200 });
        }
        if (url.includes('/cont_img_1?fields=status_code,status')) {
          return new Response(JSON.stringify({ status_code: 'FINISHED' }), { status: 200 });
        }
        if (url.endsWith('/ig_user_777/media_publish')) {
          const body = JSON.parse(String(init?.body)) as { creation_id: string };
          expect(body.creation_id).toBe('cont_img_1');
          return new Response(JSON.stringify({ id: 'ig_media_1' }), { status: 200 });
        }
        if (url.includes('/ig_media_1?fields=permalink')) {
          return new Response(JSON.stringify({ permalink: 'https://www.instagram.com/p/ABC123/' }), {
            status: 200,
          });
        }
        return new Response('', { status: 404 });
      },
    });

    const res = await publishToInstagram({
      instagramAccountId: 'ig-acc-1',
      driveAccountId: 'drive-acc-1',
      mediaKind: 'image',
      caption: 'Hello IG',
      hashtags: '#leadway',
      driveFileId: 'img-1',
      env: BASE_ENV,
      fetchImpl: fakeFetch as typeof fetch,
      pollIntervalMs: 0,
    });

    expect(res).toEqual({
      ok: true,
      mediaId: 'ig_media_1',
      publishedUrl: 'https://www.instagram.com/p/ABC123/',
    });

    const { fileId, token } = extractStreamToken(mintedUrl);
    expect(verifyProxyToken(token, fileId, PROXY_SECRET)).toEqual({ ok: false, reason: 'Token revoked' });
  });

  it('rejects PNG images for Instagram with permanent validation error', async () => {
    const fakeFetch = makeIgFetch({
      driveFiles: { 'png-1': { mimeType: 'image/png', size: '50000' } },
      graphHandler: () => new Response('', { status: 500 }),
    });

    try {
      await publishToInstagram({
        instagramAccountId: 'ig-acc-1',
        driveAccountId: 'drive-acc-1',
        mediaKind: 'image',
        driveFileId: 'png-1',
        env: BASE_ENV,
        fetchImpl: fakeFetch as typeof fetch,
        pollIntervalMs: 0,
      });
      throw new Error('Expected PNG rejection');
    } catch (err) {
      const e = err as { errorType?: string; errorSource?: string; message?: string };
      expect(e.errorType).toBe('permanent');
      expect(e.errorSource).toBe('validation');
      expect(e.message).toMatch(/jpeg/i);
    }
  });

  it('publishes a Reel with media_type=REELS and polls IN_PROGRESS -> FINISHED', async () => {
    let pollCount = 0;
    let createBody: Record<string, unknown> = {};

    const fakeFetch = makeIgFetch({
      driveFiles: { 'reel-1': { mimeType: 'video/mp4', size: '500000' } },
      graphHandler: (url, init) => {
        if (url.endsWith('/ig_user_777/media')) {
          createBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
          return new Response(JSON.stringify({ id: 'cont_reel_1' }), { status: 200 });
        }
        if (url.includes('/cont_reel_1?fields=status_code,status')) {
          pollCount += 1;
          return new Response(
            JSON.stringify({ status_code: pollCount < 2 ? 'IN_PROGRESS' : 'FINISHED' }),
            { status: 200 },
          );
        }
        if (url.endsWith('/ig_user_777/media_publish')) {
          return new Response(JSON.stringify({ id: 'ig_reel_1' }), { status: 200 });
        }
        if (url.includes('/ig_reel_1?fields=permalink')) {
          return new Response(JSON.stringify({ permalink: 'https://www.instagram.com/reel/XYZ/' }), {
            status: 200,
          });
        }
        return new Response('', { status: 404 });
      },
    });

    const res = await publishToInstagram({
      instagramAccountId: 'ig-acc-1',
      driveAccountId: 'drive-acc-1',
      mediaKind: 'reel',
      caption: 'Watch this reel',
      driveFileId: 'reel-1',
      env: BASE_ENV,
      fetchImpl: fakeFetch as typeof fetch,
      pollIntervalMs: 0,
    });

    expect(createBody.media_type).toBe('REELS');
    expect(pollCount).toBe(2);
    expect(res).toEqual({
      ok: true,
      mediaId: 'ig_reel_1',
      publishedUrl: 'https://www.instagram.com/reel/XYZ/',
    });
  });

  it('publishes a Carousel (2 children + parent + publish + permalink) and revokes all tokens', async () => {
    const mintedUrls: string[] = [];
    const createdPayloads: Array<Record<string, unknown>> = [];

    const fakeFetch = makeIgFetch({
      driveFiles: {
        'c-img': { mimeType: 'image/jpeg', size: '40000' },
        'c-vid': { mimeType: 'video/quicktime', size: '400000' },
      },
      graphHandler: (url, init) => {
        if (url.endsWith('/ig_user_777/media')) {
          const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
          createdPayloads.push(body);
          if (typeof body.image_url === 'string') mintedUrls.push(body.image_url);
          if (typeof body.video_url === 'string') mintedUrls.push(body.video_url);
          const id = `cont_${createdPayloads.length}`;
          return new Response(JSON.stringify({ id }), { status: 200 });
        }
        if (url.includes('?fields=status_code,status')) {
          return new Response(JSON.stringify({ status_code: 'FINISHED' }), { status: 200 });
        }
        if (url.endsWith('/ig_user_777/media_publish')) {
          const body = JSON.parse(String(init?.body)) as { creation_id: string };
          expect(body.creation_id).toBe('cont_3');
          return new Response(JSON.stringify({ id: 'ig_car_1' }), { status: 200 });
        }
        if (url.includes('/ig_car_1?fields=permalink')) {
          return new Response(JSON.stringify({ permalink: 'https://www.instagram.com/p/CAR1/' }), {
            status: 200,
          });
        }
        return new Response('', { status: 404 });
      },
    });

    const res = await publishToInstagram({
      instagramAccountId: 'ig-acc-1',
      driveAccountId: 'drive-acc-1',
      mediaKind: 'carousel',
      caption: 'Swipe left',
      carouselDriveFileIds: ['c-img', 'c-vid'],
      env: BASE_ENV,
      fetchImpl: fakeFetch as typeof fetch,
      pollIntervalMs: 0,
    });

    expect(createdPayloads).toHaveLength(3);
    expect(createdPayloads[0]).toMatchObject({ is_carousel_item: true });
    expect(createdPayloads[1]).toMatchObject({ is_carousel_item: true, media_type: 'VIDEO' });
    expect(createdPayloads[2]).toMatchObject({
      media_type: 'CAROUSEL',
      children: 'cont_1,cont_2',
      caption: 'Swipe left',
    });
    expect(res).toEqual({
      ok: true,
      mediaId: 'ig_car_1',
      publishedUrl: 'https://www.instagram.com/p/CAR1/',
    });

    expect(mintedUrls).toHaveLength(2);
    for (const u of mintedUrls) {
      const { fileId, token } = extractStreamToken(u);
      expect(verifyProxyToken(token, fileId, PROXY_SECRET)).toEqual({ ok: false, reason: 'Token revoked' });
    }
  });

  it('throws permanent instagram error when container status is ERROR and revokes token', async () => {
    let mintedUrl = '';
    const fakeFetch = makeIgFetch({
      driveFiles: { 'img-err': { mimeType: 'image/jpeg', size: '10000' } },
      graphHandler: (url, init) => {
        if (url.endsWith('/ig_user_777/media')) {
          const body = JSON.parse(String(init?.body)) as { image_url: string };
          mintedUrl = body.image_url;
          return new Response(JSON.stringify({ id: 'cont_bad' }), { status: 200 });
        }
        if (url.includes('/cont_bad?fields=status_code,status')) {
          return new Response(
            JSON.stringify({ status_code: 'ERROR', status: 'Unsupported aspect ratio' }),
            { status: 200 },
          );
        }
        return new Response('', { status: 404 });
      },
    });

    try {
      await publishToInstagram({
        instagramAccountId: 'ig-acc-1',
        driveAccountId: 'drive-acc-1',
        mediaKind: 'image',
        driveFileId: 'img-err',
        env: BASE_ENV,
        fetchImpl: fakeFetch as typeof fetch,
        pollIntervalMs: 0,
      });
      throw new Error('Expected container ERROR');
    } catch (err) {
      const e = err as { errorType?: string; errorSource?: string; message?: string };
      expect(e.errorType).toBe('permanent');
      expect(e.errorSource).toBe('instagram');
      expect(e.message).toContain('Unsupported aspect ratio');
    }

    const { fileId, token } = extractStreamToken(mintedUrl);
    expect(verifyProxyToken(token, fileId, PROXY_SECRET)).toEqual({ ok: false, reason: 'Token revoked' });
  });
});

describe('leadway-media-proxy Meta internal HTTP endpoints', () => {
  let server: Server;
  let baseUrl: string;

  beforeAll(async () => {
    server = createMediaProxyServer({
      secret: PROXY_SECRET,
      webhookSecret: WEBHOOK_SECRET,
      publishFacebook: async ({ caption }) => ({
        ok: true,
        postId: 'fb_post_mock',
        publishedUrl: 'https://www.facebook.com/fb_post_mock',
        caption,
      }),
      publishInstagram: async ({ mediaKind }) => ({
        ok: true,
        mediaId: 'ig_media_mock',
        publishedUrl: 'https://www.instagram.com/p/MOCK/',
        mediaKind,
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

  it('protects POST /media/internal/facebook-publish with HMAC and returns 200 when signed', async () => {
    const body = JSON.stringify({ facebookAccountId: 'fb-acc-1', caption: 'Hi FB' });

    const unauth = await fetch(`${baseUrl}/media/internal/facebook-publish`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body,
    });
    expect(unauth.status).toBe(401);
    expect(await unauth.json()).toMatchObject({
      ok: false,
      errorType: 'permanent',
      errorSource: 'proxy',
    });

    const nowTs = Math.floor(Date.now() / 1000);
    const sig = signN8nWebhook(body, nowTs, WEBHOOK_SECRET);
    const okRes = await fetch(`${baseUrl}/media/internal/facebook-publish`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-leadway-timestamp': String(nowTs),
        'x-leadway-signature': sig,
      },
      body,
    });
    expect(okRes.status).toBe(200);
    expect(await okRes.json()).toMatchObject({
      ok: true,
      postId: 'fb_post_mock',
      publishedUrl: 'https://www.facebook.com/fb_post_mock',
    });
  });

  it('protects POST /media/internal/instagram-publish with HMAC and returns 200 when signed', async () => {
    const body = JSON.stringify({
      instagramAccountId: 'ig-acc-1',
      mediaKind: 'reel',
      driveFileId: 'drive-reel-1',
    });

    const unauth = await fetch(`${baseUrl}/media/internal/instagram-publish`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body,
    });
    expect(unauth.status).toBe(401);

    const nowTs = Math.floor(Date.now() / 1000);
    const sig = signN8nWebhook(body, nowTs, WEBHOOK_SECRET);
    const okRes = await fetch(`${baseUrl}/media/internal/instagram-publish`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-leadway-timestamp': String(nowTs),
        'x-leadway-signature': sig,
      },
      body,
    });
    expect(okRes.status).toBe(200);
    expect(await okRes.json()).toMatchObject({
      ok: true,
      mediaId: 'ig_media_mock',
      publishedUrl: 'https://www.instagram.com/p/MOCK/',
    });
  });
});
