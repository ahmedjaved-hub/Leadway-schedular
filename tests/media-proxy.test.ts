import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Server } from 'node:http';
import { mintMediaProxyToken } from '@/lib/security/hmac';
import { createMediaProxyServer } from '../vps/media-proxy/server.mjs';

const SECRET = 'shared-media-proxy-secret-32-chars!!';
let server: Server;
let baseUrl: string;

beforeAll(async () => {
  server = createMediaProxyServer({ secret: SECRET });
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

  it('rejects unsigned, expired, or cross-file /media/stream requests with 401', async () => {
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

  it('accepts valid Vercel-minted HMAC token and returns Phase 2 stub 501', async () => {
    const nowSec = Math.floor(Date.now() / 1000);
    const valid = mintMediaProxyToken({ fileId: 'file-A', purpose: 'preview', exp: nowSec + 300 }, SECRET);
    const res = await fetch(
      `${baseUrl}/media/stream?fileId=file-A&token=${encodeURIComponent(valid)}`,
    );
    expect(res.status).toBe(501);
    const body = (await res.json()) as { fileId: string };
    expect(body.fileId).toBe('file-A');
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
