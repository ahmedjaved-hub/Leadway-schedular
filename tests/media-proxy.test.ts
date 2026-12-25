import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Server } from 'node:http';
import { encryptToken } from '@/lib/security/crypto';
import { mintMediaProxyToken } from '@/lib/security/hmac';
import { createMediaProxyServer } from '../vps/media-proxy/server.mjs';
import { streamDriveFileFromSupabase } from '../vps/media-proxy/drive-stream.mjs';

const SECRET = 'shared-media-proxy-secret-32-chars!!';
const SAMPLE_BYTES = Buffer.from('0123456789');
let server: Server;
let baseUrl: string;

beforeAll(async () => {
  server = createMediaProxyServer({
    secret: SECRET,
    streamDriveFile: async ({ purpose, rangeHeader }) => {
      if (rangeHeader === 'bytes=0-3') {
        const slice = SAMPLE_BYTES.subarray(0, 4);
        return {
          status: 206,
          contentType: 'video/mp4',
          contentLength: slice.length,
          contentRange: `bytes 0-3/${SAMPLE_BYTES.length}`,
          fileName: 'clip.mp4',
          purpose,
          stream: Readable.from(slice),
        };
      }
      return {
        status: 200,
        contentType: 'video/mp4',
        contentLength: SAMPLE_BYTES.length,
        contentRange: null,
        fileName: 'clip.mp4',
        purpose,
        stream: Readable.from(SAMPLE_BYTES),
      };
    },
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

describe('leadway-media-proxy sidecar', () => {
  it('returns 200 on /media/health', async () => {
    const res = await fetch(`${baseUrl}/media/health`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { ok: boolean; service: string };
    expect(body.ok).toBe(true);
    expect(body.service).toBe('leadway-media-proxy');
  });

  it('rejects unsigned, expired, tampered, or cross-file /media/stream requests with 401', async () => {
    const noToken = await fetch(`${baseUrl}/media/stream?fileId=file-A`);
    expect(noToken.status).toBe(401);

    const nowSec = Math.floor(Date.now() / 1000);
    const expired = mintMediaProxyToken({ fileId: 'file-A', purpose: 'preview', exp: nowSec - 10 }, SECRET);
    const expRes = await fetch(
      `${baseUrl}/media/stream?fileId=file-A&token=${encodeURIComponent(expired)}`,
    );
    expect(expRes.status).toBe(401);

    const tokenForA = mintMediaProxyToken({ fileId: 'file-A', purpose: 'preview', exp: nowSec + 300 }, SECRET);
    const [payloadPart] = tokenForA.split('.');
    const tamperedSig = await fetch(
      `${baseUrl}/media/stream?fileId=file-A&token=${encodeURIComponent(`${payloadPart}.tampered-sig`)}`,
    );
    expect(tamperedSig.status).toBe(401);

    const wrongFile = await fetch(
      `${baseUrl}/media/stream?fileId=file-B&token=${encodeURIComponent(tokenForA)}`,
    );
    expect(wrongFile.status).toBe(401);
  });

  it('streams 206 Partial Content with Content-Range for preview Range requests', async () => {
    const nowSec = Math.floor(Date.now() / 1000);
    const valid = mintMediaProxyToken(
      { fileId: 'file-A', accountId: 'acc-1', purpose: 'preview', exp: nowSec + 300 },
      SECRET,
    );
    const res = await fetch(
      `${baseUrl}/media/stream?fileId=file-A&token=${encodeURIComponent(valid)}`,
      { headers: { Range: 'bytes=0-3' } },
    );
    expect(res.status).toBe(206);
    expect(res.headers.get('content-range')).toBe('bytes 0-3/10');
    expect(res.headers.get('accept-ranges')).toBe('bytes');
    expect(await res.text()).toBe('0123');
  });

  it('sets Content-Disposition attachment with real fileName when purpose is download', async () => {
    const nowSec = Math.floor(Date.now() / 1000);
    const valid = mintMediaProxyToken(
      { fileId: 'file-A', accountId: 'acc-1', purpose: 'download', fileName: 'my-reel.mp4', exp: nowSec + 300 },
      SECRET,
    );
    const res = await fetch(
      `${baseUrl}/media/stream?fileId=file-A&token=${encodeURIComponent(valid)}`,
    );
    expect(res.status).toBe(200);
    expect(res.headers.get('content-disposition')).toBe('attachment; filename="my-reel.mp4"');
    expect(await res.text()).toBe('0123456789');
  });

  it('streamDriveFileFromSupabase decrypts token, retries on 401 refresh, and marks revoked on invalid_grant', async () => {
    const keyHex = '0123456789abcdef'.repeat(4);
    const encAccess = encryptToken('expired-access', keyHex);
    const encRefresh = encryptToken('valid-refresh', keyHex);
    const calls: string[] = [];

    const fakeFetch = async (url: string | URL | Request, init?: RequestInit) => {
      const u = String(url);
      calls.push(`${init?.method ?? 'GET'} ${u}`);
      if (u.includes('/rpc/get_social_account_token')) {
        return new Response(
          JSON.stringify([{ encrypted_access_token: encAccess, encrypted_refresh_token: encRefresh }]),
          { status: 200 },
        );
      }
      if (u.includes('drive/v3/files/file-Z')) {
        const auth = new Headers(init?.headers).get('authorization');
        if (auth === 'Bearer expired-access') {
          return new Response('unauthorized', { status: 401 });
        }
        return new Response('hello', {
          status: 206,
          headers: {
            'content-type': 'video/mp4',
            'content-length': '5',
            'content-range': 'bytes 0-4/10',
          },
        });
      }
      if (u.includes('oauth2.googleapis.com/token')) {
        return new Response(JSON.stringify({ access_token: 'fresh-access', expires_in: 3600 }), {
          status: 200,
        });
      }
      return new Response(null, { status: 204 });
    };

    const result = await streamDriveFileFromSupabase({
      fileId: 'file-Z',
      accountId: 'acc-1',
      purpose: 'download',
      fileName: 'promo.mp4',
      rangeHeader: 'bytes=0-4',
      env: {
        SUPABASE_URL: 'https://proj.supabase.co',
        SUPABASE_SERVICE_ROLE_KEY: 'srv-key',
        TOKEN_ENCRYPTION_KEY: keyHex,
        GOOGLE_CLIENT_ID: 'cid',
        GOOGLE_CLIENT_SECRET: 'csec',
      },
      fetchImpl: fakeFetch as typeof fetch,
    });

    expect(result.status).toBe(206);
    expect(result.fileName).toBe('promo.mp4');
    expect(calls.some((c) => c.includes('/rpc/upsert_social_account_token'))).toBe(true);
    expect(calls.some((c) => c.startsWith('PATCH') && c.includes('/rest/v1/social_accounts'))).toBe(true);

    // Now test invalid_grant transitions account to revoked
    let revokedPatched = false;
    const revokedFetch = async (url: string | URL | Request, init?: RequestInit) => {
      const u = String(url);
      if (u.includes('/rpc/get_social_account_token')) {
        return new Response(
          JSON.stringify([{ encrypted_access_token: encAccess, encrypted_refresh_token: encRefresh }]),
          { status: 200 },
        );
      }
      if (u.includes('drive/v3/files/file-Z')) return new Response('unauthorized', { status: 401 });
      if (u.includes('oauth2.googleapis.com/token')) {
        return new Response(JSON.stringify({ error: 'invalid_grant' }), { status: 400 });
      }
      if (init?.method === 'PATCH' && u.includes('/rest/v1/social_accounts')) {
        if (String(init.body).includes('"revoked"')) revokedPatched = true;
        return new Response(null, { status: 204 });
      }
      return new Response('', { status: 200 });
    };

    await expect(
      streamDriveFileFromSupabase({
        fileId: 'file-Z',
        accountId: 'acc-1',
        purpose: 'preview',
        env: {
          SUPABASE_URL: 'https://proj.supabase.co',
          SUPABASE_SERVICE_ROLE_KEY: 'srv-key',
          TOKEN_ENCRYPTION_KEY: keyHex,
          GOOGLE_CLIENT_ID: 'cid',
          GOOGLE_CLIENT_SECRET: 'csec',
        },
        fetchImpl: revokedFetch as typeof fetch,
      }),
    ).rejects.toThrow(/revoked|refresh/i);
    expect(revokedPatched).toBe(true);
  });
});

describe('VPS n8n health workflow & Docker proxy config', () => {
  it('reads raw binary body via getBinaryDataBuffer (filesystem-safe) and pins webhookId + N8N_PROXY_HOPS', () => {
    const wf = JSON.parse(
      readFileSync(join(process.cwd(), 'n8n/workflows/wf00-health-check.json'), 'utf8'),
    ) as {
      nodes: Array<{ type: string; webhookId?: string; parameters?: { jsCode?: string } }>;
    };

    const webhookNode = wf.nodes.find((n) => n.type === 'n8n-nodes-base.webhook');
    expect(webhookNode?.webhookId).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
    );

    const codeNode = wf.nodes.find((n) => n.type === 'n8n-nodes-base.code');
    expect(codeNode?.parameters?.jsCode).toContain('getBinaryDataBuffer');
    expect(codeNode?.parameters?.jsCode).not.toContain('item.binary.data.data');

    const compose = readFileSync(join(process.cwd(), 'vps/docker-compose.yml'), 'utf8');
    expect(compose).toContain('N8N_PROXY_HOPS=1');
  });
});
