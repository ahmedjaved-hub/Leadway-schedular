import { createCipheriv, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { signN8nWebhook } from '@/lib/security/hmac';

const ALL_WORKFLOWS = [
  'n8n/workflows/wf00-health-check.json',
  'n8n/workflows/wf01-account-token-refresh.json',
  'n8n/workflows/wf02-content-submission.json',
  'n8n/workflows/wf03-content-scheduler.json',
  'n8n/workflows/wf04-youtube-publisher.json',
  'n8n/workflows/wf05-facebook-publisher.json',
  'n8n/workflows/wf06-instagram-publisher.json',
  'n8n/workflows/wf10-google-drive-manager.json',
  'n8n/workflows/wf11-error-handler.json',
];

const PHASE4_WORKFLOWS = [
  'n8n/workflows/wf01-account-token-refresh.json',
  'n8n/workflows/wf05-facebook-publisher.json',
  'n8n/workflows/wf06-instagram-publisher.json',
];

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type WorkflowNode = {
  id: string;
  name: string;
  type: string;
  typeVersion: number;
  webhookId?: string;
  parameters?: {
    path?: string;
    options?: { rawBody?: boolean };
    jsCode?: string;
    conditions?: {
      boolean?: unknown;
      combinator?: string;
      options?: { version?: number };
      conditions?: unknown[];
    };
  };
};

type WorkflowDoc = {
  name: string;
  nodes: WorkflowNode[];
};

function loadWorkflow(rel: string): WorkflowDoc {
  return JSON.parse(readFileSync(join(process.cwd(), rel), 'utf8')) as WorkflowDoc;
}

const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor as new (
  ...args: string[]
) => (...vals: unknown[]) => Promise<Array<{ json: { statusCode: number; payload: Record<string, unknown> } }>>;

function encryptToken(plaintext: string, keyHex: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', Buffer.from(keyHex, 'hex'), iv, { authTagLength: 16 });
  const enc = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  return ['v1', iv.toString('base64'), cipher.getAuthTag().toString('base64'), enc.toString('base64')].join(':');
}

describe('Phase 4 n8n workflows contract (WF05, WF06, updated WF01)', () => {
  it('enforces n8n 1.88.0 structural rules across WF05, WF06, and WF01 and unique UUID webhookIds across all workflows', () => {
    const seenWebhookIds = new Set<string>();

    for (const rel of ALL_WORKFLOWS) {
      const wf = loadWorkflow(rel);
      for (const node of wf.nodes) {
        if (node.type === 'n8n-nodes-base.webhook') {
          expect(node.webhookId, `${rel} webhookId must be UUID`).toMatch(UUID_RE);
          expect(seenWebhookIds.has(node.webhookId!), `${rel} duplicate webhookId ${node.webhookId}`).toBe(false);
          seenWebhookIds.add(node.webhookId!);
          expect(node.parameters?.options?.rawBody, `${rel} webhook must enable rawBody`).toBe(true);
        }
      }
    }

    for (const rel of PHASE4_WORKFLOWS) {
      const wf = loadWorkflow(rel);
      expect(wf.name.length).toBeGreaterThan(3);

      for (const node of wf.nodes) {
        if (node.type === 'n8n-nodes-base.if') {
          const cond = node.parameters?.conditions;
          expect(cond?.boolean, `${rel} If v2 must not use legacy conditions.boolean`).toBeUndefined();
          expect(Array.isArray(cond?.conditions), `${rel} If v2 must use conditions.conditions[]`).toBe(true);
          expect(cond?.options?.version, `${rel} If v2 must set options.version=2`).toBe(2);
          expect(cond?.combinator, `${rel} If v2 must set combinator=and`).toBe('and');
        }
        if (node.type === 'n8n-nodes-base.code') {
          const code = node.parameters?.jsCode ?? '';
          expect(code, `${rel} must read raw body with getBinaryDataBuffer`).toContain('getBinaryDataBuffer');
          expect(code, `${rel} must not assume base64 item.binary.data.data`).not.toContain('item.binary.data.data');
          expect(code, `${rel} must use this.helpers.httpRequest`).toContain('this.helpers.httpRequest');
          expect(code, `${rel} must not use bare fetch()`).not.toMatch(/\bfetch\s*\(/);
        }
      }
    }

    const wf3Code = loadWorkflow('n8n/workflows/wf03-content-scheduler.json').nodes.find(
      (n) => n.type === 'n8n-nodes-base.code',
    )?.parameters?.jsCode ?? '';
    const wf5 = loadWorkflow('n8n/workflows/wf05-facebook-publisher.json');
    const wf6 = loadWorkflow('n8n/workflows/wf06-instagram-publisher.json');

    const wf5Path = wf5.nodes.find((n) => n.type === 'n8n-nodes-base.webhook')?.parameters?.path;
    const wf6Path = wf6.nodes.find((n) => n.type === 'n8n-nodes-base.webhook')?.parameters?.path;

    expect(wf5Path).toBe('leadway-publish-facebook');
    expect(wf6Path).toBe('leadway-publish-instagram');
    expect(wf3Code).toContain(`/webhook/${wf5Path}`);
    expect(wf3Code).toContain(`/webhook/${wf6Path}`);
    const wf3Timeout = wf3Code.match(/timeout\s*:\s*(\d+)/);
    expect(wf3Timeout, 'WF03 must configure timeout >= 240000 for WF06 dispatch').not.toBeNull();
    expect(Number(wf3Timeout![1])).toBeGreaterThanOrEqual(240000);

    const wf11Code = loadWorkflow('n8n/workflows/wf11-error-handler.json').nodes.find(
      (n) => n.type === 'n8n-nodes-base.code',
    )?.parameters?.jsCode ?? '';
    expect(wf11Code).toContain('publishing_status=neq.published');
    expect(wf11Code).toContain("['youtube', 'facebook', 'instagram'].includes(errorSource)");

    const wf6Code = wf6.nodes.find((n) => n.type === 'n8n-nodes-base.code')?.parameters?.jsCode ?? '';
    const timeoutMatch = wf6Code.match(/timeout\s*:\s*(\d+)/);
    expect(timeoutMatch, 'WF06 must configure timeout >= 120000 for Reel container polling').not.toBeNull();
    expect(Number(timeoutMatch![1])).toBeGreaterThanOrEqual(120000);
  });

  it('executes WF05 Facebook Publisher for text/link and media posts and delegates errors to WF11', async () => {
    const jsCode =
      loadWorkflow('n8n/workflows/wf05-facebook-publisher.json').nodes.find((n) => n.type === 'n8n-nodes-base.code')
        ?.parameters?.jsCode ?? '';
    const fn = new AsyncFunction('$input', '$env', 'require', jsCode);
    const secret = 'wf05-webhook-secret-32-chars!!!!!';
    const env = {
      N8N_WEBHOOK_SECRET: secret,
      SUPABASE_URL: 'https://proj.supabase.co',
      SUPABASE_SERVICE_ROLE_KEY: 'srv-key',
      N8N_INTERNAL_URL: 'http://127.0.0.1:5678',
      MEDIA_PROXY_INTERNAL_URL: 'http://127.0.0.1:4000',
    };

    const calls: Array<{ method: string; url: string; body?: unknown }> = [];
    const job = {
      id: 'pp-fb-1',
      social_account_id: 'acc-fb-1',
      user_id: 'user-1',
      caption: 'Hello Facebook',
      title: 'Launch',
      media_file_id: 'mf-1',
      platform_options: { link_url: 'https://example.com' },
      attempt_count: 1,
      max_attempts: 5,
    };
    const rawBody = JSON.stringify({ job });
    const ts = Math.floor(Date.now() / 1000);
    const sig = signN8nWebhook(rawBody, ts, secret);

    const out = await fn.call(
      {
        helpers: {
          getBinaryDataBuffer: async () => Buffer.from(rawBody, 'utf8'),
          httpRequest: async (opts: { method?: string; url: string; body?: unknown }) => {
            calls.push({ method: opts.method ?? 'GET', url: opts.url, body: opts.body });
            if (opts.url.includes('/rest/v1/media_files')) {
              return { statusCode: 200, body: [{ google_drive_file_id: 'drive-fb-1', mime_type: 'image/jpeg' }] };
            }
            if (opts.url.includes('/media/internal/facebook-publish')) {
              return {
                statusCode: 200,
                body: { postId: 'fb_post_123', publishedUrl: 'https://www.facebook.com/fb_post_123' },
              };
            }
            return { statusCode: 200, body: [] };
          },
        },
      },
      {
        first: () => ({
          json: { headers: { 'x-leadway-timestamp': String(ts), 'x-leadway-signature': sig } },
          binary: { data: { data: 'filesystem-v2' } },
        }),
      },
      env,
      require,
    );

    expect(out[0].json.statusCode).toBe(200);
    expect(out[0].json.payload).toMatchObject({
      ok: true,
      postId: 'fb_post_123',
      publishedUrl: 'https://www.facebook.com/fb_post_123',
    });

    const proxyCall = calls.find((c) => c.url.endsWith('/media/internal/facebook-publish'));
    expect(JSON.parse(String(proxyCall?.body))).toEqual({
      facebookAccountId: 'acc-fb-1',
      caption: 'Hello Facebook',
      title: 'Launch',
      linkUrl: 'https://example.com',
      driveFileId: 'drive-fb-1',
    });
    expect(calls.some((c) => c.method === 'PATCH' && c.url.includes('/rest/v1/post_platforms'))).toBe(true);
    expect(calls.some((c) => c.method === 'POST' && c.url.includes('/rest/v1/publishing_logs'))).toBe(true);

    // Missing media record delegates permanent google_drive error to WF11
    const errCalls: Array<{ url: string; body?: unknown }> = [];
    const missBody = JSON.stringify({ job: { ...job, media_file_id: 'mf-missing' } });
    const missSig = signN8nWebhook(missBody, ts, secret);
    const missOut = await fn.call(
      {
        helpers: {
          getBinaryDataBuffer: async () => Buffer.from(missBody, 'utf8'),
          httpRequest: async (opts: { url: string; body?: unknown }) => {
            errCalls.push({ url: opts.url, body: opts.body });
            if (opts.url.includes('/rest/v1/media_files')) return { statusCode: 200, body: [] };
            return { statusCode: 200, body: {} };
          },
        },
      },
      {
        first: () => ({
          json: { headers: { 'x-leadway-timestamp': String(ts), 'x-leadway-signature': missSig } },
          binary: { data: { data: 'filesystem-v2' } },
        }),
      },
      env,
      require,
    );
    expect(missOut[0].json.statusCode).toBe(404);
    const wf11Call = errCalls.find((c) => c.url.endsWith('/webhook/leadway-handle-error'));
    expect(JSON.parse(String(wf11Call?.body))).toMatchObject({
      workflowName: 'wf05-facebook-publisher',
      errorType: 'permanent',
      errorSource: 'google_drive',
    });
  });

  it('executes WF06 Instagram Publisher preserving carousel Drive file order and handling missing records', async () => {
    const jsCode =
      loadWorkflow('n8n/workflows/wf06-instagram-publisher.json').nodes.find((n) => n.type === 'n8n-nodes-base.code')
        ?.parameters?.jsCode ?? '';
    const fn = new AsyncFunction('$input', '$env', 'require', jsCode);
    const secret = 'wf06-webhook-secret-32-chars!!!!!';
    const env = {
      N8N_WEBHOOK_SECRET: secret,
      SUPABASE_URL: 'https://proj.supabase.co',
      SUPABASE_SERVICE_ROLE_KEY: 'srv-key',
      N8N_INTERNAL_URL: 'http://127.0.0.1:5678',
      MEDIA_PROXY_INTERNAL_URL: 'http://127.0.0.1:4000',
    };

    const calls: Array<{ method: string; url: string; body?: unknown; timeout?: number }> = [];
    const job = {
      id: 'pp-ig-1',
      social_account_id: 'acc-ig-1',
      user_id: 'user-1',
      caption: 'Carousel caption',
      media_file_id: null,
      platform_options: {
        media_kind: 'carousel',
        hashtags: '#leadway',
        carousel_media_file_ids: ['mf-b', 'mf-a', 'mf-c'],
      },
      attempt_count: 1,
      max_attempts: 5,
    };
    const rawBody = JSON.stringify({ job });
    const ts = Math.floor(Date.now() / 1000);
    const sig = signN8nWebhook(rawBody, ts, secret);

    const out = await fn.call(
      {
        helpers: {
          getBinaryDataBuffer: async () => Buffer.from(rawBody, 'utf8'),
          httpRequest: async (opts: { method?: string; url: string; body?: unknown; timeout?: number }) => {
            calls.push({ method: opts.method ?? 'GET', url: opts.url, body: opts.body, timeout: opts.timeout });
            if (opts.url.includes('/rest/v1/media_files')) {
              // Intentionally return out of order to verify WF06 preserves carousel_media_file_ids order
              return {
                statusCode: 200,
                body: [
                  { id: 'mf-c', google_drive_file_id: 'drive-c' },
                  { id: 'mf-a', google_drive_file_id: 'drive-a' },
                  { id: 'mf-b', google_drive_file_id: 'drive-b' },
                ],
              };
            }
            if (opts.url.includes('/media/internal/instagram-publish')) {
              return {
                statusCode: 200,
                body: { mediaId: 'ig_media_999', publishedUrl: 'https://www.instagram.com/p/abc/' },
              };
            }
            return { statusCode: 200, body: [] };
          },
        },
      },
      {
        first: () => ({
          json: { headers: { 'x-leadway-timestamp': String(ts), 'x-leadway-signature': sig } },
          binary: { data: { data: 'filesystem-v2' } },
        }),
      },
      env,
      require,
    );

    expect(out[0].json.statusCode).toBe(200);
    expect(out[0].json.payload).toMatchObject({
      ok: true,
      mediaId: 'ig_media_999',
      publishedUrl: 'https://www.instagram.com/p/abc/',
    });

    const proxyCall = calls.find((c) => c.url.endsWith('/media/internal/instagram-publish'));
    expect(proxyCall?.timeout).toBeGreaterThanOrEqual(120000);
    expect(JSON.parse(String(proxyCall?.body))).toEqual({
      instagramAccountId: 'acc-ig-1',
      mediaKind: 'carousel',
      caption: 'Carousel caption',
      hashtags: '#leadway',
      driveFileId: null,
      carouselDriveFileIds: ['drive-b', 'drive-a', 'drive-c'],
    });

    // Missing carousel item delegates permanent google_drive error to WF11
    const errCalls: Array<{ url: string; body?: unknown }> = [];
    const missOut = await fn.call(
      {
        helpers: {
          getBinaryDataBuffer: async () => Buffer.from(rawBody, 'utf8'),
          httpRequest: async (opts: { url: string; body?: unknown }) => {
            errCalls.push({ url: opts.url, body: opts.body });
            if (opts.url.includes('/rest/v1/media_files')) {
              return { statusCode: 200, body: [{ id: 'mf-a', google_drive_file_id: 'drive-a' }] };
            }
            return { statusCode: 200, body: {} };
          },
        },
      },
      {
        first: () => ({
          json: { headers: { 'x-leadway-timestamp': String(ts), 'x-leadway-signature': sig } },
          binary: { data: { data: 'filesystem-v2' } },
        }),
      },
      env,
      require,
    );
    expect(missOut[0].json.statusCode).toBe(404);
    const wf11Call = errCalls.find((c) => c.url.endsWith('/webhook/leadway-handle-error'));
    expect(JSON.parse(String(wf11Call?.body))).toMatchObject({
      workflowName: 'wf06-instagram-publisher',
      errorType: 'permanent',
      errorSource: 'google_drive',
    });
  });

  it('executes WF01 Meta health sweep for expiring/expired Instagram tokens and revoked Facebook Page tokens', async () => {
    const jsCode =
      loadWorkflow('n8n/workflows/wf01-account-token-refresh.json').nodes.find((n) => n.type === 'n8n-nodes-base.code')
        ?.parameters?.jsCode ?? '';
    const fn = new AsyncFunction('$input', '$env', 'require', jsCode);
    const keyHex = 'a'.repeat(64);
    const env = {
      SUPABASE_URL: 'https://proj.supabase.co',
      SUPABASE_SERVICE_ROLE_KEY: 'srv-key',
      TOKEN_ENCRYPTION_KEY: keyHex,
      META_GRAPH_API_VERSION: 'v25.0',
    };

    const patched: Array<{ url: string; body: Record<string, unknown> }> = [];
    const logged: Array<Record<string, unknown>> = [];

    const expiredIso = new Date(Date.now() - 3600 * 1000).toISOString();
    const expiringIso = new Date(Date.now() + 3 * 86400 * 1000).toISOString();

    const out = await fn.call(
      {
        helpers: {
          getBinaryDataBuffer: async () => Buffer.from('{}', 'utf8'),
          httpRequest: async (opts: { method?: string; url: string; body?: Record<string, unknown> }) => {
            if (opts.url.includes('platform=in.(google_drive,youtube)')) {
              return { statusCode: 200, body: [] };
            }
            if (opts.url.includes('platform=in.(facebook,instagram)')) {
              return {
                statusCode: 200,
                body: [
                  {
                    id: 'ig-expired',
                    user_id: 'u1',
                    platform: 'instagram',
                    platform_account_id: 'ig_1',
                    account_name: 'IG Expired',
                    token_expiry: expiredIso,
                  },
                  {
                    id: 'ig-expiring',
                    user_id: 'u1',
                    platform: 'instagram',
                    platform_account_id: 'ig_2',
                    account_name: 'IG Expiring',
                    connection_status: 'connected',
                    token_expiry: expiringIso,
                  },
                  {
                    id: 'ig-already-expiring',
                    user_id: 'u1',
                    platform: 'instagram',
                    platform_account_id: 'ig_3',
                    account_name: 'IG Already Expiring',
                    connection_status: 'expiring',
                    token_expiry: expiringIso,
                  },
                  {
                    id: 'fb-revoked',
                    user_id: 'u1',
                    platform: 'facebook',
                    platform_account_id: 'fb_1',
                    account_name: 'FB Page',
                    connection_status: 'connected',
                    token_expiry: null,
                  },
                ],
              };
            }
            if (opts.url.includes('/rpc/get_social_account_token')) {
              return {
                statusCode: 200,
                body: [{ encrypted_access_token: encryptToken('meta-tok', keyHex) }],
              };
            }
            if (opts.url.startsWith('https://graph.facebook.com/v25.0/ig_2') || opts.url.startsWith('https://graph.facebook.com/v25.0/ig_3')) {
              return { statusCode: 200, body: { id: 'ig_ok' } };
            }
            if (opts.url.startsWith('https://graph.facebook.com/v25.0/fb_1')) {
              return { statusCode: 400, body: { error: { code: 190, message: 'Session has expired' } } };
            }
            if (opts.method === 'PATCH' && opts.url.includes('/rest/v1/social_accounts')) {
              patched.push({ url: opts.url, body: opts.body ?? {} });
            }
            if (opts.method === 'POST' && opts.url.includes('/rest/v1/publishing_logs')) {
              logged.push(opts.body ?? {});
            }
            return { statusCode: 200, body: [] };
          },
        },
      },
      { first: () => ({ json: {} }) },
      env,
      require,
    );

    expect(out[0].json.statusCode).toBe(200);
    expect(out[0].json.payload).toMatchObject({
      ok: true,
      checked: 0,
      refreshed: 0,
      failed: 0,
      metaChecked: 4,
      metaAlerts: 3,
    });

    // ig-already-expiring must NOT re-emit duplicate expiring warnings every 6 hours
    expect(patched.some((p) => p.url.includes('id=eq.ig-already-expiring'))).toBe(false);

    expect(patched).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ url: expect.stringContaining('id=eq.ig-expired'), body: { connection_status: 'expired' } }),
        expect.objectContaining({ url: expect.stringContaining('id=eq.ig-expiring'), body: { connection_status: 'expiring' } }),
        expect.objectContaining({ url: expect.stringContaining('id=eq.fb-revoked'), body: { connection_status: 'revoked' } }),
      ]),
    );
    expect(logged.map((l) => l.action)).toEqual(
      expect.arrayContaining(['meta_token_expired', 'meta_token_expiring', 'meta_token_revoked']),
    );
  });
});
