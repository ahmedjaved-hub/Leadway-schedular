import { beforeEach, describe, expect, it, vi } from 'vitest';

const {
  mockRequireOwnerSession,
  mockCreateServerSupabaseClient,
  mockGetServerEnv,
  mockFetch,
} = vi.hoisted(() => ({
  mockRequireOwnerSession: vi.fn(),
  mockCreateServerSupabaseClient: vi.fn(),
  mockGetServerEnv: vi.fn(),
  mockFetch: vi.fn(),
}));

vi.mock('@/lib/auth/owner-guard', () => ({
  requireOwnerSession: mockRequireOwnerSession,
}));

vi.mock('@/lib/supabase/server', () => ({
  createServerSupabaseClient: mockCreateServerSupabaseClient,
}));

vi.mock('@/lib/env', () => ({
  getServerEnv: mockGetServerEnv,
}));

import { GET as getInsights } from '@/app/api/insights/route';
import { GET as exportInsights } from '@/app/api/insights/export/route';
import { POST as collectInsights } from '@/app/api/insights/collect/route';
import { verifyN8nWebhook } from '@/lib/security/hmac';

function createQueryChain(result: { data: unknown; error: unknown }) {
  const calls: Array<{ method: string; args: unknown[] }> = [];
  const chain: Record<string, unknown> = { __calls: calls };
  const methods = ['select', 'eq', 'in', 'gte', 'lte', 'order', 'limit', 'is', 'maybeSingle'];
  for (const method of methods) {
    chain[method] = vi.fn((...args: unknown[]) => {
      calls.push({ method, args });
      return chain;
    });
  }
  chain.then = (resolve: (val: unknown) => unknown, reject?: (reason: unknown) => unknown) =>
    Promise.resolve(result).then(resolve, reject);
  return chain;
}

function makeSupabaseMock(tables: {
  user_settings?: { data: unknown; error: unknown };
  social_accounts?: { data: unknown; error: unknown };
  analytics_snapshots?: { data: unknown; error: unknown };
  analytics_snapshots_queue?: Array<{ data: unknown; error: unknown }>;
  post_platforms?: { data: unknown; error: unknown };
}) {
  const snapshotChains: Array<Record<string, unknown>> = [];
  const queue = [...(tables.analytics_snapshots_queue ?? [])];

  return {
    snapshotChains,
    from: vi.fn((table: string) => {
      if (table === 'user_settings') {
        return createQueryChain(
          tables.user_settings ?? { data: { default_timezone: 'Asia/Karachi' }, error: null },
        );
      }
      if (table === 'social_accounts') {
        return createQueryChain(tables.social_accounts ?? { data: [], error: null });
      }
      if (table === 'analytics_snapshots') {
        const nextResult =
          queue.length > 0
            ? queue.shift()!
            : (tables.analytics_snapshots ?? { data: [], error: null });
        const chain = createQueryChain(nextResult);
        snapshotChains.push(chain);
        return chain;
      }
      if (table === 'post_platforms') {
        return createQueryChain(tables.post_platforms ?? { data: [], error: null });
      }
      throw new Error(`Unexpected table: ${table}`);
    }),
  };
}

describe('Insights API routes', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubGlobal('fetch', mockFetch);
    mockGetServerEnv.mockReturnValue({
      N8N_WEBHOOK_BASE_URL: 'https://n8n.example.com',
      N8N_WEBHOOK_SECRET: '0123456789abcdef0123456789abcdef',
    });
  });

  describe('GET /api/insights', () => {
    it('returns 401 when unauthenticated', async () => {
      mockRequireOwnerSession.mockResolvedValue({
        ok: false,
        status: 401,
        error: 'Authentication required',
      });

      const res = await getInsights(new Request('http://localhost:3000/api/insights'));
      expect(res.status).toBe(401);
      await expect(res.json()).resolves.toEqual({ error: 'Authentication required' });
    });

    it('returns 400 on invalid custom range (from > to or missing dates)', async () => {
      mockRequireOwnerSession.mockResolvedValue({
        ok: true,
        user: { id: 'owner-1', email: 'owner@leadway.test' },
      });

      const invertedRes = await getInsights(
        new Request(
          'http://localhost:3000/api/insights?range=custom&from=2026-12-20&to=2026-12-10',
        ),
      );
      expect(invertedRes.status).toBe(400);
      const invertedBody = (await invertedRes.json()) as { error?: string };
      expect(invertedBody.error).toBeTruthy();

      const missingRes = await getInsights(
        new Request('http://localhost:3000/api/insights?range=custom'),
      );
      expect(missingRes.status).toBe(400);
    });

    it('returns aggregated null-safe insights payload and available accounts', async () => {
      mockRequireOwnerSession.mockResolvedValue({
        ok: true,
        user: { id: 'owner-1', email: 'owner@leadway.test' },
      });

      const sb = makeSupabaseMock({
        social_accounts: {
          data: [
            {
              id: '11111111-1111-4111-8111-111111111111',
              platform: 'youtube',
              account_name: 'Leadway YT',
              username: '@leadwayyt',
              connection_status: 'connected',
            },
            {
              id: '22222222-2222-4222-8222-222222222222',
              platform: 'instagram',
              account_name: 'Leadway IG',
              username: '@leadwayig',
              connection_status: 'connected',
            },
          ],
          error: null,
        },
        analytics_snapshots_queue: [
          {
            data: [
              {
                social_account_id: '11111111-1111-4111-8111-111111111111',
                post_platform_id: null,
                metric_name: 'followers',
                metric_value: 1500,
                collected_at: '2026-12-25T10:00:00.000Z',
                date_range: 'lifetime',
              },
              {
                social_account_id: '11111111-1111-4111-8111-111111111111',
                post_platform_id: null,
                metric_name: 'views',
                metric_value: 4200,
                collected_at: '2026-12-25T10:00:00.000Z',
                date_range: '30d',
              },
            ],
            error: null,
          },
          {
            data: [
              {
                social_account_id: '11111111-1111-4111-8111-111111111111',
                post_platform_id: 'post-1',
                metric_name: 'views',
                metric_value: 800,
                collected_at: '2026-12-25T10:00:00.000Z',
                date_range: 'lifetime',
              },
              {
                social_account_id: '11111111-1111-4111-8111-111111111111',
                post_platform_id: 'post-1',
                metric_name: 'likes',
                metric_value: 64,
                collected_at: '2026-12-25T10:00:00.000Z',
                date_range: 'lifetime',
              },
            ],
            error: null,
          },
        ],
        post_platforms: {
          data: [
            {
              id: 'post-1',
              social_account_id: '11111111-1111-4111-8111-111111111111',
              platform: 'youtube',
              title: null,
              caption: null,
              published_at: '2026-12-20T09:00:00.000Z',
              published_url: 'https://youtube.com/watch?v=abc',
              scheduled_posts: { content_name: 'Product Demo Video' },
            },
          ],
          error: null,
        },
      });
      mockCreateServerSupabaseClient.mockResolvedValue(sb);

      const res = await getInsights(
        new Request('http://localhost:3000/api/insights?range=30d&platform=youtube'),
      );
      expect(res.status).toBe(200);
      const body = (await res.json()) as {
        ok: boolean;
        data: {
          kpis: { followers: number | null; views: number | null; impressions: number | null };
          topPosts: Array<{ title: string; views: number | null; engagementRate: number | null }>;
        };
        availableAccounts: Array<{ id: string }>;
      };

      expect(body.ok).toBe(true);
      expect(body.availableAccounts).toHaveLength(2);
      expect(body.data.kpis.followers).toBe(1500);
      expect(body.data.kpis.views).toBe(4200);
      expect(body.data.kpis.impressions).toBeNull();
      expect(body.data.topPosts[0]).toMatchObject({
        title: 'Product Demo Video',
        views: 800,
        engagementRate: 8,
      });

      // Verify split account vs post snapshot queries so post snapshots never truncate account trends
      expect(sb.snapshotChains).toHaveLength(2);
      const accountCalls = sb.snapshotChains[0].__calls as Array<{ method: string; args: unknown[] }>;
      const postCalls = sb.snapshotChains[1].__calls as Array<{ method: string; args: unknown[] }>;
      expect(accountCalls).toContainEqual({ method: 'is', args: ['post_platform_id', null] });
      expect(accountCalls).toContainEqual({
        method: 'in',
        args: ['date_range', ['lifetime', '30d']],
      });
      expect(postCalls).toContainEqual({ method: 'in', args: ['post_platform_id', ['post-1']] });
      expect(postCalls).toContainEqual({ method: 'eq', args: ['date_range', 'lifetime'] });
    });

    it('returns 500 when Supabase analytics_snapshots query fails', async () => {
      mockRequireOwnerSession.mockResolvedValue({
        ok: true,
        user: { id: 'owner-1', email: 'owner@leadway.test' },
      });

      mockCreateServerSupabaseClient.mockResolvedValue(
        makeSupabaseMock({
          social_accounts: {
            data: [
              {
                id: '11111111-1111-4111-8111-111111111111',
                platform: 'youtube',
                account_name: 'Leadway YT',
                username: '@leadwayyt',
                connection_status: 'connected',
              },
            ],
            error: null,
          },
          analytics_snapshots: {
            data: null,
            error: { message: 'database unavailable' },
          },
          post_platforms: { data: [], error: null },
        }),
      );

      const res = await getInsights(new Request('http://localhost:3000/api/insights?range=30d'));
      expect(res.status).toBe(500);
      await expect(res.json()).resolves.toEqual({ error: 'Failed to load analytics snapshots' });
    });
  });

  describe('GET /api/insights/export', () => {
    it('returns 401 when unauthenticated', async () => {
      mockRequireOwnerSession.mockResolvedValue({
        ok: false,
        status: 401,
        error: 'Authentication required',
      });

      const res = await exportInsights(new Request('http://localhost:3000/api/insights/export'));
      expect(res.status).toBe(401);
    });

    it('returns CSV with download headers, nosniff, and empty cells for null metrics (never 0)', async () => {
      mockRequireOwnerSession.mockResolvedValue({
        ok: true,
        user: { id: 'owner-1', email: 'owner@leadway.test' },
      });

      mockCreateServerSupabaseClient.mockResolvedValue(
        makeSupabaseMock({
          social_accounts: {
            data: [
              {
                id: '11111111-1111-4111-8111-111111111111',
                platform: 'instagram',
                account_name: 'Leadway IG',
                username: '@leadwayig',
                connection_status: 'connected',
              },
            ],
            error: null,
          },
          analytics_snapshots: {
            data: [
              {
                social_account_id: '11111111-1111-4111-8111-111111111111',
                post_platform_id: null,
                metric_name: 'followers',
                metric_value: 85,
                collected_at: '2026-12-25T10:00:00.000Z',
                date_range: '7d',
              },
              {
                social_account_id: '11111111-1111-4111-8111-111111111111',
                post_platform_id: null,
                metric_name: 'views',
                metric_value: null,
                collected_at: '2026-12-25T10:00:00.000Z',
                date_range: '7d',
              },
            ],
            error: null,
          },
          post_platforms: {
            data: [],
            error: null,
          },
        }),
      );

      const res = await exportInsights(
        new Request('http://localhost:3000/api/insights/export?range=7d'),
      );
      expect(res.status).toBe(200);
      expect(res.headers.get('content-type')).toBe('text/csv; charset=utf-8');
      expect(res.headers.get('content-disposition')).toBe(
        'attachment; filename="leadway-insights-7d.csv"',
      );
      expect(res.headers.get('cache-control')).toBe('no-store');
      expect(res.headers.get('x-content-type-options')).toBe('nosniff');

      const csv = await res.text();
      const lines = csv.split('\r\n');
      expect(lines[0]).toBe(
        'Record Type,Platform,Account,Post Title,Published At,Followers,Views,Reach,Impressions,Engagement,Likes,Comments,Shares,Audience Growth,Engagement Rate (%),URL',
      );
      // Followers is 85; Views, Reach, Impressions, Engagement, Likes, Comments, Shares, Audience Growth are all null -> empty cells, NEVER 0
      expect(lines[1]).toBe('account,instagram,Leadway IG,,,85,,,,,,,,,,');
    });

    it('redacts sensitive tokens before writing CSV output', async () => {
      mockRequireOwnerSession.mockResolvedValue({
        ok: true,
        user: { id: 'owner-1', email: 'owner@leadway.test' },
      });

      mockCreateServerSupabaseClient.mockResolvedValue(
        makeSupabaseMock({
          social_accounts: {
            data: [
              {
                id: '11111111-1111-4111-8111-111111111111',
                platform: 'youtube',
                account_name: 'Leadway YT',
                username: '@leadwayyt',
                connection_status: 'connected',
              },
            ],
            error: null,
          },
          post_platforms: {
            data: [
              {
                id: 'post-1',
                social_account_id: '11111111-1111-4111-8111-111111111111',
                platform: 'youtube',
                title: 'Demo',
                caption: null,
                published_at: '2026-12-20T09:00:00.000Z',
                published_url: 'https://youtube.com/watch?v=1&access_token=supersecretvalue',
              },
            ],
            error: null,
          },
        }),
      );

      const res = await exportInsights(
        new Request('http://localhost:3000/api/insights/export?range=30d'),
      );
      expect(res.status).toBe(200);
      const csv = await res.text();
      expect(csv).not.toContain('supersecretvalue');
      expect(csv).toContain('access_token=[REDACTED]');
    });
  });

  describe('POST /api/insights/collect', () => {
    it('returns 401 when unauthenticated', async () => {
      mockRequireOwnerSession.mockResolvedValue({
        ok: false,
        status: 401,
        error: 'Authentication required',
      });

      const res = await collectInsights(
        new Request('http://localhost:3000/api/insights/collect', { method: 'POST' }),
      );
      expect(res.status).toBe(401);
    });

    it('returns 400 on invalid JSON or validation error', async () => {
      mockRequireOwnerSession.mockResolvedValue({
        ok: true,
        user: { id: 'owner-1', email: 'owner@leadway.test' },
      });

      const badJsonRes = await collectInsights(
        new Request('http://localhost:3000/api/insights/collect', {
          method: 'POST',
          body: '{not-json',
        }),
      );
      expect(badJsonRes.status).toBe(400);

      const badPlatformRes = await collectInsights(
        new Request('http://localhost:3000/api/insights/collect', {
          method: 'POST',
          body: JSON.stringify({ platform: 'tiktok' }),
        }),
      );
      expect(badPlatformRes.status).toBe(400);
    });

    it('signs and forwards collection request to n8n WF09 webhook', async () => {
      mockRequireOwnerSession.mockResolvedValue({
        ok: true,
        user: { id: 'owner-1', email: 'owner@leadway.test' },
      });

      mockFetch.mockResolvedValue(
        new Response(
          JSON.stringify({
            ok: true,
            collectedAccounts: 2,
            insertedSnapshots: 14,
            measuredPosts: 3,
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        ),
      );

      const res = await collectInsights(
        new Request('http://localhost:3000/api/insights/collect', {
          method: 'POST',
          body: JSON.stringify({ dateRange: '7d', platform: 'youtube' }),
        }),
      );

      expect(res.status).toBe(200);
      await expect(res.json()).resolves.toMatchObject({
        ok: true,
        collectedAccounts: 2,
        insertedSnapshots: 14,
        measuredPosts: 3,
      });

      expect(mockFetch).toHaveBeenCalledTimes(1);
      const [calledUrl, init] = mockFetch.mock.calls[0] as [string, RequestInit];
      expect(calledUrl).toBe('https://n8n.example.com/webhook/leadway-collect-analytics');
      expect(init.method).toBe('POST');

      const headers = init.headers as Record<string, string>;
      const rawBody = init.body as string;
      expect(JSON.parse(rawBody)).toEqual({
        userId: 'owner-1',
        dateRange: '7d',
        platform: 'youtube',
      });
      expect(
        verifyN8nWebhook({
          body: rawBody,
          timestampHeader: headers['x-leadway-timestamp'],
          signatureHeader: headers['x-leadway-signature'],
          secret: '0123456789abcdef0123456789abcdef',
        }),
      ).toBe(true);
    });

    it('does not spread array JSON responses from n8n and returns 502 on upstream failure', async () => {
      mockRequireOwnerSession.mockResolvedValue({
        ok: true,
        user: { id: 'owner-1', email: 'owner@leadway.test' },
      });

      mockFetch.mockResolvedValueOnce(
        new Response(JSON.stringify([{ collectedAccounts: 1 }]), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
      );

      const arrRes = await collectInsights(
        new Request('http://localhost:3000/api/insights/collect', {
          method: 'POST',
          body: JSON.stringify({ dateRange: '30d' }),
        }),
      );
      expect(arrRes.status).toBe(200);
      await expect(arrRes.json()).resolves.toEqual({ ok: true });

      mockFetch.mockResolvedValueOnce(
        new Response(JSON.stringify({ ok: false, error: 'collector timeout' }), {
          status: 502,
          headers: { 'content-type': 'application/json' },
        }),
      );

      const errRes = await collectInsights(
        new Request('http://localhost:3000/api/insights/collect', {
          method: 'POST',
          body: JSON.stringify({ dateRange: '30d' }),
        }),
      );
      expect(errRes.status).toBe(502);
      await expect(errRes.json()).resolves.toEqual({ error: 'collector timeout' });
    });
  });
});
