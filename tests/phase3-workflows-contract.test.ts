import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { signN8nWebhook } from '@/lib/security/hmac';

const WORKFLOW_FILES = [
  'n8n/workflows/wf01-account-token-refresh.json',
  'n8n/workflows/wf02-content-submission.json',
  'n8n/workflows/wf03-content-scheduler.json',
  'n8n/workflows/wf04-youtube-publisher.json',
  'n8n/workflows/wf11-error-handler.json',
];

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

describe('Phase 3 n8n workflows contract (WF1, WF2, WF3, WF4, WF11)', () => {
  it('validates UUID webhookIds, zero bare fetch(), and filesystem-safe getBinaryDataBuffer across all 5 workflows', () => {
    for (const rel of WORKFLOW_FILES) {
      const wf = JSON.parse(readFileSync(join(process.cwd(), rel), 'utf8')) as {
        name: string;
        nodes: Array<{
          type: string;
          webhookId?: string;
          parameters?: { jsCode?: string };
        }>;
      };

      expect(wf.name.length).toBeGreaterThan(3);

      for (const node of wf.nodes) {
        if (node.type === 'n8n-nodes-base.webhook') {
          expect(node.webhookId, `${rel} webhookId`).toMatch(UUID_RE);
        }
        if (node.type === 'n8n-nodes-base.if') {
          const cond = (node.parameters as { conditions?: { boolean?: unknown; conditions?: unknown[] } })?.conditions;
          expect(cond?.boolean, `${rel} If v2 must not use legacy v1 conditions.boolean`).toBeUndefined();
          expect(Array.isArray(cond?.conditions), `${rel} If v2 must use conditions.conditions[]`).toBe(true);
        }
        if (node.type === 'n8n-nodes-base.code') {
          const code = node.parameters?.jsCode ?? '';
          expect(code, `${rel} must not use bare fetch()`).not.toMatch(/\bfetch\s*\(/);
          expect(code, `${rel} must not decode item.binary.data.data`).not.toContain(
            'item.binary.data.data',
          );
        }
      }
    }

    const wf3 = readFileSync(join(process.cwd(), 'n8n/workflows/wf03-content-scheduler.json'), 'utf8');
    expect(wf3).toContain('claim_due_post_platforms');

    const wf4 = readFileSync(join(process.cwd(), 'n8n/workflows/wf04-youtube-publisher.json'), 'utf8');
    expect(wf4).toContain('/media/internal/youtube-upload');

    const caddy = readFileSync(join(process.cwd(), 'vps/Caddyfile'), 'utf8');
    expect(caddy).toContain('/media/internal/*');
  });

  it('executes WF11 error handler code node for transient/rate_limit/auth/permanent classification & backoff', async () => {
    const wf11 = JSON.parse(
      readFileSync(join(process.cwd(), 'n8n/workflows/wf11-error-handler.json'), 'utf8'),
    ) as {
      nodes: Array<{ type: string; parameters?: { jsCode?: string } }>;
    };
    const jsCode = wf11.nodes.find((n) => n.type === 'n8n-nodes-base.code')?.parameters?.jsCode ?? '';

    const secret = 'wf11-webhook-secret-32-chars!!!!!';
    const body = JSON.stringify({
      postPlatformId: 'pp-1',
      socialAccountId: 'acc-1',
      userId: 'user-1',
      workflowName: 'wf04-youtube-publisher',
      errorType: 'rate_limit',
      errorMessage: 'YouTube 429 quota exceeded',
      attemptCount: 3,
      maxAttempts: 5,
    });
    const ts = Math.floor(Date.now() / 1000);
    const sig = signN8nWebhook(body, ts, secret);

    const patches: Array<{ url: string; body: unknown }> = [];
    const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor as new (
      ...args: string[]
    ) => (...vals: unknown[]) => Promise<Array<{ json: { statusCode: number; payload: { ok: boolean; willRetry: boolean; backoffMinutes: number } } }>>;

    const fn = new AsyncFunction('$input', '$env', 'require', jsCode);
    const ctx = {
      helpers: {
        getBinaryDataBuffer: async () => Buffer.from(body, 'utf8'),
        httpRequest: async (opts: { url: string; method?: string; body?: unknown }) => {
          patches.push({ url: opts.url, body: opts.body });
          return { statusCode: 200, body: [] };
        },
      },
    };

    const res = await fn.call(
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
        N8N_WEBHOOK_SECRET: secret,
        SUPABASE_URL: 'https://proj.supabase.co',
        SUPABASE_SERVICE_ROLE_KEY: 'srv-key',
      },
      require,
    );

    expect(res[0].json.statusCode).toBe(200);
    expect(res[0].json.payload).toMatchObject({
      ok: true,
      willRetry: true,
      backoffMinutes: 8,
    });
    expect(patches.some((p) => p.url.includes('/rest/v1/post_platforms'))).toBe(true);
    expect(patches.some((p) => p.url.includes('/rest/v1/publishing_logs'))).toBe(true);

    // Verify auth error from google_drive does NOT revoke the YouTube channel, and quota does NOT retry/revoke
    const runCase = async (payloadObj: Record<string, unknown>) => {
      const reqs: Array<{ url: string; body: unknown }> = [];
      const b = JSON.stringify(payloadObj);
      const t = Math.floor(Date.now() / 1000);
      const s = signN8nWebhook(b, t, secret);
      const out = await fn.call(
        {
          helpers: {
            getBinaryDataBuffer: async () => Buffer.from(b, 'utf8'),
            httpRequest: async (opts: { url: string; body?: unknown }) => {
              reqs.push({ url: opts.url, body: opts.body });
              return { statusCode: 200, body: [] };
            },
          },
        },
        {
          first: () => ({
            json: { headers: { 'x-leadway-timestamp': String(t), 'x-leadway-signature': s } },
            binary: { data: { data: 'filesystem-v2' } },
          }),
        },
        {
          N8N_WEBHOOK_SECRET: secret,
          SUPABASE_URL: 'https://proj.supabase.co',
          SUPABASE_SERVICE_ROLE_KEY: 'srv-key',
        },
        require,
      );
      return { payload: out[0].json.payload, reqs };
    };

    const driveErr = await runCase({
      postPlatformId: 'pp-2',
      socialAccountId: 'yt-acc-healthy',
      userId: 'user-1',
      errorType: 'auth',
      errorSource: 'google_drive',
      errorMessage: 'Drive 401',
      attemptCount: 1,
      maxAttempts: 5,
    });
    expect(driveErr.payload.willRetry).toBe(false);
    expect(driveErr.reqs.some((r) => r.url.includes('/rest/v1/social_accounts'))).toBe(false);

    const capped = await runCase({
      postPlatformId: 'pp-3',
      userId: 'user-1',
      errorType: 'transient',
      errorMessage: '503',
      attemptCount: 8,
      maxAttempts: 10,
    });
    expect(capped.payload).toMatchObject({ willRetry: true, backoffMinutes: 60 });
  });
});
