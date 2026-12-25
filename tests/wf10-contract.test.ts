import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { signN8nWebhook } from '@/lib/security/hmac';
import { verifyProxyToken } from '../vps/media-proxy/verify.mjs';

describe('WF10 Google Drive Manager workflow contract', () => {
  it('defines UUID webhookId, getBinaryDataBuffer HMAC check, httpRequest (no bare fetch), and token refresh', () => {
    const wf = JSON.parse(
      readFileSync(join(process.cwd(), 'n8n/workflows/wf10-google-drive-manager.json'), 'utf8'),
    ) as {
      nodes: Array<{ type: string; webhookId?: string; parameters?: { jsCode?: string; path?: string } }>;
    };

    const webhook = wf.nodes.find((n) => n.type === 'n8n-nodes-base.webhook');
    expect(webhook?.parameters?.path).toBe('leadway-drive');
    expect(webhook?.webhookId).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
    );

    const code = wf.nodes
      .filter((n) => n.type === 'n8n-nodes-base.code')
      .map((n) => n.parameters?.jsCode ?? '')
      .join('\n');

    expect(code).toContain('getBinaryDataBuffer');
    expect(code).not.toContain('item.binary.data.data');
    expect(code).toContain('this.helpers.httpRequest');
    expect(code).not.toMatch(/\bfetch\s*\(/);
    expect(code).toContain('oauth2.googleapis.com/token');
    expect(code).toContain('invalid_grant');
    expect(code).toContain('mint_stream_url');
  });

  it('executes WF10 mint_stream_url code node and emits a token accepted by leadway-media-proxy', async () => {
    const wf = JSON.parse(
      readFileSync(join(process.cwd(), 'n8n/workflows/wf10-google-drive-manager.json'), 'utf8'),
    ) as {
      nodes: Array<{ type: string; parameters?: { jsCode?: string } }>;
    };
    const jsCode = wf.nodes.find((n) => n.type === 'n8n-nodes-base.code')?.parameters?.jsCode ?? '';

    const webhookSecret = 'wf10-webhook-secret-32-chars!!!!!';
    const proxySecret = 'wf10-media-proxy-secret-32-chars!';
    const body = JSON.stringify({
      action: 'mint_stream_url',
      fileId: 'drive-file-99',
      accountId: 'acc-9',
      purpose: 'ig_publish',
      ttlSec: 600,
    });
    const ts = Math.floor(Date.now() / 1000);
    const sig = signN8nWebhook(body, ts, webhookSecret);

    const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor as new (
      ...args: string[]
    ) => (...vals: unknown[]) => Promise<Array<{ json: { statusCode: number; payload: { ok: boolean; streamUrl?: string } } }>>;

    const fn = new AsyncFunction('$input', '$env', 'require', jsCode);
    const ctx = {
      helpers: {
        getBinaryDataBuffer: async () => Buffer.from(body, 'utf8'),
        httpRequest: async () => {
          throw new Error('Unexpected HTTP call');
        },
      },
    };
    const result = await fn.call(
      ctx,
      {
        first: () => ({
          json: {
            headers: {
              'x-leadway-timestamp': String(ts),
              'x-leadway-signature': sig,
            },
          },
          binary: { data: { data: 'filesystem-v2' } },
        }),
      },
      {
        N8N_WEBHOOK_SECRET: webhookSecret,
        MEDIA_PROXY_SECRET: proxySecret,
        N8N_HOST: 'leadway.duckdns.org',
      },
      require,
    );

    expect(result[0].json.statusCode).toBe(200);
    expect(result[0].json.payload.ok).toBe(true);
    const streamUrl = new URL(result[0].json.payload.streamUrl ?? '');
    const token = streamUrl.searchParams.get('token') ?? '';
    const verified = verifyProxyToken(token, 'drive-file-99', proxySecret);
    expect(verified.ok).toBe(true);
  });
});
