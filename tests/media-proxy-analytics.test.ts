import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Server } from 'node:http';
import { encryptToken } from '@/lib/security/crypto';
import { signN8nWebhook } from '@/lib/security/hmac';
import { collectAnalyticsSnapshots } from '../vps/media-proxy/analytics-collect.mjs';
import { createMediaProxyServer } from '../vps/media-proxy/server.mjs';

const PROXY_SECRET = 'shared-media-proxy-secret-32-chars!!';
const WEBHOOK_SECRET = 'shared-n8n-webhook-secret-32-chars!!';
const KEY_HEX = '0123456789abcdef'.repeat(4);

const BASE_ENV = {
  SUPABASE_URL: 'https://proj.supabase.co',
  SUPABASE_SERVICE_ROLE_KEY: 'srv-key',
  TOKEN_ENCRYPTION_KEY: KEY_HEX,
  GOOGLE_CLIENT_ID: 'google-cid',
  GOOGLE_CLIENT_SECRET: 'google-csecret',
  META_GRAPH_API_VERSION: 'v25.0',
};

interface StoredSnapshot {
  user_id: string;
  social_account_id: string;
  post_platform_id: string | null;
  metric_name: string;
  metric_value: number | null;
  collected_at: string;
  date_range: string;
}

function createSupabaseMock(seed?: {
  accounts?: Array<Record<string, unknown>>;
  tokens?: Record<string, { access: string; refresh?: string | null }>;
  postPlatforms?: Record<string, Array<{ id: string; published_post_id: string | null }>>;
}) {
  const accounts = seed?.accounts ?? [];
  const tokens = seed?.tokens ?? {};
  const postPlatforms = seed?.postPlatforms ?? {};
  const snapshots: StoredSnapshot[] = [];
  const snapshotPostBatches: StoredSnapshot[][] = [];
  const tokenUpserts: Array<Record<string, unknown>> = [];

  const handleSupabase = async (urlStr: string, init?: RequestInit): Promise<Response | null> => {
    if (!urlStr.startsWith(BASE_ENV.SUPABASE_URL)) return null;
    const url = new URL(urlStr);
    const method = (init?.method ?? 'GET').toUpperCase();

    if (url.pathname === '/rest/v1/rpc/get_social_account_token') {
      const body = JSON.parse(String(init?.body ?? '{}')) as { p_social_account_id: string };
      const tok = tokens[body.p_social_account_id];
      if (!tok) return new Response(JSON.stringify([]), { status: 200 });
      return new Response(
        JSON.stringify([
          {
            encrypted_access_token: encryptToken(tok.access, KEY_HEX),
            encrypted_refresh_token: tok.refresh ? encryptToken(tok.refresh, KEY_HEX) : null,
          },
        ]),
        { status: 200 },
      );
    }

    if (url.pathname === '/rest/v1/rpc/upsert_social_account_token') {
      tokenUpserts.push(JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>);
      return new Response('', { status: 200 });
    }

    if (url.pathname === '/rest/v1/social_accounts') {
      if (method === 'PATCH') return new Response('', { status: 200 });
      let rows = [...accounts];
      const idFilter = url.searchParams.get('id');
      if (idFilter?.startsWith('eq.')) {
        rows = rows.filter((r) => r.id === idFilter.slice(3));
      }
      const userIdFilter = url.searchParams.get('user_id');
      if (userIdFilter?.startsWith('eq.')) {
        rows = rows.filter((r) => r.user_id === userIdFilter.slice(3));
      }
      const platformFilter = url.searchParams.get('platform');
      if (platformFilter?.startsWith('eq.')) {
        rows = rows.filter((r) => r.platform === platformFilter.slice(3));
      } else if (platformFilter?.startsWith('in.(') && platformFilter.endsWith(')')) {
        const set = new Set(platformFilter.slice(4, -1).split(','));
        rows = rows.filter((r) => set.has(String(r.platform)));
      }
      const statusFilter = url.searchParams.get('connection_status');
      if (statusFilter?.startsWith('in.(') && statusFilter.endsWith(')')) {
        const set = new Set(statusFilter.slice(4, -1).split(','));
        rows = rows.filter((r) => set.has(String(r.connection_status ?? 'connected')));
      }
      return new Response(JSON.stringify(rows), { status: 200 });
    }

    if (url.pathname === '/rest/v1/post_platforms') {
      const accFilter = url.searchParams.get('social_account_id') ?? '';
      const accId = accFilter.startsWith('eq.') ? accFilter.slice(3) : '';
      return new Response(JSON.stringify(postPlatforms[accId] ?? []), { status: 200 });
    }

    if (url.pathname === '/rest/v1/analytics_snapshots' && method === 'POST') {
      const parsed = JSON.parse(String(init?.body ?? '[]')) as StoredSnapshot | StoredSnapshot[];
      const batch = Array.isArray(parsed) ? parsed : [parsed];
      snapshotPostBatches.push(batch);
      snapshots.push(...batch);
      return new Response('', { status: 201 });
    }

    return new Response(`Unhandled Supabase route: ${method} ${url.pathname}`, { status: 404 });
  };

  return { handleSupabase, snapshots, snapshotPostBatches, tokenUpserts };
}

describe('collectAnalyticsSnapshots', () => {
  it('collects YouTube channel stats (hiddenSubscriberCount & whitespace -> null NOT 0), lifetime_views, Analytics v2 channel==<id> net audience_growth, batched video stats, and refreshes token on 401', async () => {
    const sb = createSupabaseMock({
      accounts: [
        {
          id: 'yt-acc-1',
          user_id: 'user-1',
          platform: 'youtube',
          platform_account_id: 'UC_channel_1',
          account_name: 'Leadway YT',
          connection_status: 'connected',
        },
      ],
      tokens: {
        'yt-acc-1': { access: 'expired-yt-tok', refresh: 'valid-yt-refresh' },
      },
      postPlatforms: {
        'yt-acc-1': [
          { id: 'pp-yt-1', published_post_id: 'vid_1' },
          { id: 'pp-yt-2', published_post_id: 'vid_2' },
        ],
      },
    });

    const requestedUrls: string[] = [];

    const fakeFetch: typeof fetch = (async (url: string | URL | Request, init?: RequestInit) => {
      const u = String(url);
      const sbRes = await sb.handleSupabase(u, init);
      if (sbRes) return sbRes;
      requestedUrls.push(u);

      if (u === 'https://oauth2.googleapis.com/token') {
        return new Response(JSON.stringify({ access_token: 'fresh-yt-tok', expires_in: 3600 }), {
          status: 200,
        });
      }

      const auth = new Headers(init?.headers).get('authorization');
      if (auth === 'Bearer expired-yt-tok') {
        return new Response(JSON.stringify({ error: { code: 401, message: 'Invalid Credentials' } }), {
          status: 401,
        });
      }

      if (u.startsWith('https://youtube.googleapis.com/youtube/v3/channels?')) {
        expect(u).toContain('part=statistics');
        expect(u).toContain('id=UC_channel_1');
        return new Response(
          JSON.stringify({
            items: [
              {
                id: 'UC_channel_1',
                statistics: {
                  viewCount: '12500',
                  subscriberCount: '0',
                  hiddenSubscriberCount: true,
                },
              },
            ],
          }),
          { status: 200 },
        );
      }

      if (u.startsWith('https://youtubeanalytics.googleapis.com/v2/reports?')) {
        expect(u).toContain('ids=channel==UC_channel_1');
        expect(u).toContain('metrics=views,likes,comments,shares,subscribersGained,subscribersLost');
        return new Response(
          JSON.stringify({
            columnHeaders: [
              { name: 'views' },
              { name: 'likes' },
              { name: 'comments' },
              { name: 'shares' },
              { name: 'subscribersGained' },
              { name: 'subscribersLost' },
            ],
            rows: [[4200, 310, 45, 25, 3, 7]],
          }),
          { status: 200 },
        );
      }

      if (u.startsWith('https://youtube.googleapis.com/youtube/v3/videos?')) {
        expect(u).toContain('part=statistics');
        expect(u).toContain('id=vid_1,vid_2');
        return new Response(
          JSON.stringify({
            items: [
              {
                id: 'vid_1',
                statistics: { viewCount: '900', likeCount: '50', commentCount: '10' },
              },
              {
                id: 'vid_2',
                statistics: { viewCount: '300', likeCount: '   ' }, // whitespace & omitted stats MUST stay null
              },
            ],
          }),
          { status: 200 },
        );
      }

      return new Response('Not found', { status: 404 });
    }) as typeof fetch;

    const result = await collectAnalyticsSnapshots({
      userId: 'user-1',
      platform: 'youtube',
      dateRange: '7d',
      env: BASE_ENV,
      fetchImpl: fakeFetch,
    });

    expect(result).toMatchObject({
      ok: true,
      collectedAccounts: 1,
      dateRange: '7d',
      warnings: [],
    });
    expect(sb.tokenUpserts).toHaveLength(1);
    expect(sb.snapshotPostBatches).toHaveLength(1); // single batched insert per account
    expect(result.insertedSnapshots).toBe(sb.snapshots.length);

    const findMetric = (name: string, postPlatformId: string | null = null) =>
      sb.snapshots.find((s) => s.metric_name === name && s.post_platform_id === postPlatformId);

    // hiddenSubscriberCount=true MUST store null, NOT 0; lifetime channel views stored as lifetime_views (NOT account_views)
    expect(findMetric('followers')).toMatchObject({ metric_value: null, date_range: 'lifetime' });
    expect(findMetric('lifetime_views')).toMatchObject({ metric_value: 12500, date_range: 'lifetime' });
    expect(findMetric('account_views')).toBeUndefined();

    // Period report metrics (net audience_growth = 3 - 7 = -4)
    expect(findMetric('views')).toMatchObject({ metric_value: 4200, date_range: '7d' });
    expect(findMetric('likes')).toMatchObject({ metric_value: 310, date_range: '7d' });
    expect(findMetric('comments')).toMatchObject({ metric_value: 45, date_range: '7d' });
    expect(findMetric('shares')).toMatchObject({ metric_value: 25, date_range: '7d' });
    expect(findMetric('audience_growth')).toMatchObject({ metric_value: -4, date_range: '7d' });
    expect(findMetric('engagement')).toMatchObject({ metric_value: 380, date_range: '7d' });

    // Video 1
    expect(findMetric('views', 'pp-yt-1')).toMatchObject({ metric_value: 900, date_range: 'lifetime' });
    expect(findMetric('likes', 'pp-yt-1')).toMatchObject({ metric_value: 50, date_range: 'lifetime' });
    expect(findMetric('comments', 'pp-yt-1')).toMatchObject({ metric_value: 10, date_range: 'lifetime' });

    // Video 2: whitespace ('   ') and omitted stats MUST stay null, NOT 0!
    expect(findMetric('views', 'pp-yt-2')).toMatchObject({ metric_value: 300, date_range: 'lifetime' });
    expect(findMetric('likes', 'pp-yt-2')).toMatchObject({ metric_value: null, date_range: 'lifetime' });
    expect(findMetric('comments', 'pp-yt-2')).toMatchObject({ metric_value: null, date_range: 'lifetime' });
  });

  it('keeps YouTube channel & video stats intact when Analytics v2 returns 403', async () => {
    const sb = createSupabaseMock({
      accounts: [
        {
          id: 'yt-acc-2',
          user_id: 'user-1',
          platform: 'youtube',
          platform_account_id: 'UC_CHAN_2',
          account_name: 'No Analytics YT',
          connection_status: 'connected',
        },
      ],
      tokens: { 'yt-acc-2': { access: 'yt-tok-2' } },
    });

    const fakeFetch: typeof fetch = (async (url: string | URL | Request, init?: RequestInit) => {
      const u = String(url);
      const sbRes = await sb.handleSupabase(u, init);
      if (sbRes) return sbRes;

      if (u.startsWith('https://youtube.googleapis.com/youtube/v3/channels?')) {
        return new Response(
          JSON.stringify({
            items: [{ id: 'UC_CHAN_2', statistics: { viewCount: '500', subscriberCount: '42', hiddenSubscriberCount: false } }],
          }),
          { status: 200 },
        );
      }
      if (u.startsWith('https://youtubeanalytics.googleapis.com/v2/reports?')) {
        return new Response(
          JSON.stringify({ error: { code: 403, message: 'YouTube Analytics API has not been used in project' } }),
          { status: 403 },
        );
      }
      return new Response('Not found', { status: 404 });
    }) as typeof fetch;

    const result = await collectAnalyticsSnapshots({
      platform: 'youtube',
      env: BASE_ENV,
      fetchImpl: fakeFetch,
    });

    expect(result.ok).toBe(true);
    expect(result.collectedAccounts).toBe(1);
    expect(result.warnings).toHaveLength(1);
    expect(result.warnings[0]).toMatch(/youtube analytics/i);
    expect(sb.snapshots.find((s) => s.metric_name === 'followers')?.metric_value).toBe(42);
    expect(sb.snapshots.find((s) => s.metric_name === 'lifetime_views')?.metric_value).toBe(500);
    expect(sb.snapshots.find((s) => s.metric_name === 'account_views')).toBeUndefined();
  });

  it('collects Facebook Page v25.0 active metrics (NEVER deprecated page_impressions/page_fans), isolates deleted posts, and keeps missing shares as null', async () => {
    const sb = createSupabaseMock({
      accounts: [
        {
          id: 'fb-acc-1',
          user_id: 'user-1',
          platform: 'facebook',
          platform_account_id: 'page_123',
          account_name: 'Leadway Page',
          connection_status: 'connected',
        },
      ],
      tokens: {
        'fb-acc-1': { access: 'fb-page-token' },
      },
      postPlatforms: {
        'fb-acc-1': [
          { id: 'pp-fb-deleted', published_post_id: 'page_123_deleted' },
          { id: 'pp-fb-live', published_post_id: 'page_123_live' },
        ],
      },
    });

    const requestedMetaUrls: string[] = [];

    const fakeFetch: typeof fetch = (async (url: string | URL | Request, init?: RequestInit) => {
      const u = String(url);
      const sbRes = await sb.handleSupabase(u, init);
      if (sbRes) return sbRes;
      requestedMetaUrls.push(u);

      if (u === 'https://graph.facebook.com/v25.0/page_123?fields=followers_count') {
        return new Response(JSON.stringify({ id: 'page_123', followers_count: 1850 }), { status: 200 });
      }

      if (u.startsWith('https://graph.facebook.com/v25.0/page_123/insights?')) {
        expect(u).toContain('metric=page_views_total,page_media_view,page_post_engagements');
        expect(u).toContain('period=day');
        return new Response(
          JSON.stringify({
            data: [
              {
                name: 'page_views_total',
                period: 'day',
                values: [{ value: 120 }, { value: 80 }],
              },
              {
                name: 'page_media_view',
                period: 'day',
                values: [{ value: 1500 }, { value: 900 }],
              },
              {
                name: 'page_post_engagements',
                period: 'day',
                values: [{ value: 75 }, { value: 25 }],
              },
            ],
          }),
          { status: 200 },
        );
      }

      if (u.includes('/page_123_deleted?')) {
        return new Response(
          JSON.stringify({
            error: { code: 100, message: 'Unsupported get request. Object does not exist.' },
          }),
          { status: 400 },
        );
      }

      if (u.startsWith('https://graph.facebook.com/v25.0/page_123_live?fields=')) {
        // shares intentionally omitted by Facebook when 0/unavailable
        return new Response(
          JSON.stringify({
            id: 'page_123_live',
            reactions: { summary: { total_count: 34 } },
            comments: { summary: { total_count: 7 } },
          }),
          { status: 200 },
        );
      }

      if (u === 'https://graph.facebook.com/v25.0/page_123_live/insights?metric=post_media_view') {
        return new Response(
          JSON.stringify({
            data: [{ name: 'post_media_view', values: [{ value: 640 }] }],
          }),
          { status: 200 },
        );
      }

      return new Response('Not found', { status: 404 });
    }) as typeof fetch;

    const result = await collectAnalyticsSnapshots({
      platform: 'facebook',
      dateRange: '30d',
      env: BASE_ENV,
      fetchImpl: fakeFetch,
    });

    // Explicitly assert deprecated metrics are NEVER requested
    for (const reqUrl of requestedMetaUrls) {
      expect(reqUrl).not.toMatch(/page_impressions|page_impressions_unique|page_fans/);
    }

    expect(result.ok).toBe(true);
    expect(result.collectedAccounts).toBe(1);
    expect(result.warnings).toHaveLength(1);
    expect(result.warnings[0]).toContain('page_123_deleted');
    expect(sb.snapshotPostBatches).toHaveLength(1);

    const findMetric = (name: string, postPlatformId: string | null = null) =>
      sb.snapshots.find((s) => s.metric_name === name && s.post_platform_id === postPlatformId);

    expect(findMetric('followers')).toMatchObject({ metric_value: 1850, date_range: 'lifetime' });
    expect(findMetric('account_views')).toMatchObject({ metric_value: 200, date_range: '30d' });
    expect(findMetric('views')).toMatchObject({ metric_value: 2400, date_range: '30d' });
    expect(findMetric('engagement')).toMatchObject({ metric_value: 100, date_range: '30d' });

    expect(findMetric('likes', 'pp-fb-live')).toMatchObject({ metric_value: 34, date_range: 'lifetime' });
    expect(findMetric('comments', 'pp-fb-live')).toMatchObject({ metric_value: 7, date_range: 'lifetime' });
    // Missing shares MUST stay null, NOT 0!
    expect(findMetric('shares', 'pp-fb-live')).toMatchObject({ metric_value: null, date_range: 'lifetime' });
    expect(findMetric('views', 'pp-fb-live')).toMatchObject({ metric_value: 640, date_range: 'lifetime' });
  });

  it('collects Instagram v25.0 active metrics (NEVER deprecated impressions/plays, NO account_views duplication), preserves total_value=0, falls back when shares unsupported on photo, and handles <100 follower threshold with warning', async () => {
    const sb = createSupabaseMock({
      accounts: [
        {
          id: 'ig-acc-small',
          user_id: 'user-1',
          platform: 'instagram',
          platform_account_id: 'ig_small_1',
          account_name: 'New IG Brand',
          connection_status: 'connected',
        },
        {
          id: 'ig-acc-main',
          user_id: 'user-1',
          platform: 'instagram',
          platform_account_id: 'ig_main_2',
          account_name: 'Main IG Brand',
          connection_status: 'connected',
        },
      ],
      tokens: {
        'ig-acc-small': { access: 'ig-tok-small' },
        'ig-acc-main': { access: 'ig-tok-main' },
      },
      postPlatforms: {
        'ig-acc-small': [],
        'ig-acc-main': [{ id: 'pp-ig-photo', published_post_id: 'ig_media_photo_1' }],
      },
    });

    const requestedMetaUrls: string[] = [];

    const fakeFetch: typeof fetch = (async (url: string | URL | Request, init?: RequestInit) => {
      const u = String(url);
      const sbRes = await sb.handleSupabase(u, init);
      if (sbRes) return sbRes;
      requestedMetaUrls.push(u);

      if (u === 'https://graph.facebook.com/v25.0/ig_small_1?fields=followers_count') {
        return new Response(JSON.stringify({ id: 'ig_small_1', followers_count: 45 }), { status: 200 });
      }
      if (u.startsWith('https://graph.facebook.com/v25.0/ig_small_1/insights?')) {
        return new Response(
          JSON.stringify({
            error: {
              code: 100,
              message: 'Not enough followers: Instagram account insights require at least 100 followers.',
            },
          }),
          { status: 400 },
        );
      }

      if (u === 'https://graph.facebook.com/v25.0/ig_main_2?fields=followers_count') {
        return new Response(JSON.stringify({ id: 'ig_main_2', followers_count: 5400 }), { status: 200 });
      }
      if (u.startsWith('https://graph.facebook.com/v25.0/ig_main_2/insights?')) {
        expect(u).toContain('metric=views,reach');
        expect(u).toContain('period=day');
        expect(u).toContain('metric_type=total_value');
        return new Response(
          JSON.stringify({
            data: [
              { name: 'views', total_value: { value: 0 } },
              { name: 'reach', total_value: { value: 6300 } },
            ],
          }),
          { status: 200 },
        );
      }
      if (u === 'https://graph.facebook.com/v25.0/ig_media_photo_1?fields=like_count,comments_count') {
        return new Response(JSON.stringify({ id: 'ig_media_photo_1', like_count: 215, comments_count: 19 }), {
          status: 200,
        });
      }
      if (u === 'https://graph.facebook.com/v25.0/ig_media_photo_1/insights?metric=views,reach,shares,saved') {
        return new Response(
          JSON.stringify({
            error: { code: 100, message: 'The metric shares is not supported for this media type.' },
          }),
          { status: 400 },
        );
      }
      if (u === 'https://graph.facebook.com/v25.0/ig_media_photo_1/insights?metric=views,reach,saved') {
        return new Response(
          JSON.stringify({
            data: [
              { name: 'views', values: [{ value: 1400 }] },
              { name: 'reach', values: [{ value: 1120 }] },
              { name: 'saved', values: [{ value: 33 }] },
            ],
          }),
          { status: 200 },
        );
      }

      return new Response('Not found', { status: 404 });
    }) as typeof fetch;

    const result = await collectAnalyticsSnapshots({
      platform: 'instagram',
      dateRange: '30d',
      env: BASE_ENV,
      fetchImpl: fakeFetch,
    });

    // Explicitly assert deprecated IG metrics are NEVER requested
    for (const reqUrl of requestedMetaUrls) {
      expect(reqUrl).not.toMatch(/impressions|plays|clips_replays_count/);
    }

    expect(result.ok).toBe(true);
    expect(result.collectedAccounts).toBe(2);
    expect(result.dateRange).toBe('30d');
    expect(result.warnings).toHaveLength(1);
    expect(result.warnings[0]).toMatch(/100 followers/i);

    const findMetric = (accId: string, name: string, postPlatformId: string | null = null) =>
      sb.snapshots.find(
        (s) =>
          s.social_account_id === accId &&
          s.metric_name === name &&
          s.post_platform_id === postPlatformId,
      );

    expect(findMetric('ig-acc-small', 'followers')).toMatchObject({ metric_value: 45, date_range: 'lifetime' });
    expect(findMetric('ig-acc-main', 'followers')).toMatchObject({ metric_value: 5400, date_range: 'lifetime' });
    // total_value: { value: 0 } MUST be preserved as 0, NOT null; account_views MUST NOT be written for IG
    expect(findMetric('ig-acc-main', 'views')).toMatchObject({ metric_value: 0, date_range: '30d' });
    expect(findMetric('ig-acc-main', 'account_views')).toBeUndefined();
    expect(findMetric('ig-acc-main', 'reach')).toMatchObject({ metric_value: 6300, date_range: '30d' });

    // Photo media metrics after fallback retry without shares
    expect(findMetric('ig-acc-main', 'likes', 'pp-ig-photo')).toMatchObject({ metric_value: 215, date_range: 'lifetime' });
    expect(findMetric('ig-acc-main', 'comments', 'pp-ig-photo')).toMatchObject({ metric_value: 19, date_range: 'lifetime' });
    expect(findMetric('ig-acc-main', 'views', 'pp-ig-photo')).toMatchObject({ metric_value: 1400, date_range: 'lifetime' });
    expect(findMetric('ig-acc-main', 'reach', 'pp-ig-photo')).toMatchObject({ metric_value: 1120, date_range: 'lifetime' });
    expect(findMetric('ig-acc-main', 'saved', 'pp-ig-photo')).toMatchObject({ metric_value: 33, date_range: 'lifetime' });
    // Unsupported shares MUST remain null, NOT 0!
    expect(findMetric('ig-acc-main', 'shares', 'pp-ig-photo')).toMatchObject({ metric_value: null, date_range: 'lifetime' });
  });

  it('chunks Instagram 90d account views into <=30-day slices, fetches 30-day reach with cap warning, and never duplicates account_views', async () => {
    const sb = createSupabaseMock({
      accounts: [
        {
          id: 'ig-acc-90d',
          user_id: 'user-1',
          platform: 'instagram',
          platform_account_id: 'ig_90d_1',
          account_name: 'Quarterly IG',
          connection_status: 'connected',
        },
      ],
      tokens: { 'ig-acc-90d': { access: 'ig-tok-90d' } },
      postPlatforms: { 'ig-acc-90d': [] },
    });

    const viewSlices: Array<{ since: number; until: number }> = [];
    const reachSlices: Array<{ since: number; until: number }> = [];
    const viewResponses = [1200, 0, 2300];

    const fakeFetch: typeof fetch = (async (url: string | URL | Request, init?: RequestInit) => {
      const u = String(url);
      const sbRes = await sb.handleSupabase(u, init);
      if (sbRes) return sbRes;

      if (u === 'https://graph.facebook.com/v25.0/ig_90d_1?fields=followers_count') {
        return new Response(JSON.stringify({ id: 'ig_90d_1', followers_count: 8200 }), { status: 200 });
      }
      if (u.startsWith('https://graph.facebook.com/v25.0/ig_90d_1/insights?')) {
        const parsed = new URL(u);
        const metric = parsed.searchParams.get('metric');
        const since = Number(parsed.searchParams.get('since'));
        const until = Number(parsed.searchParams.get('until'));
        expect(parsed.searchParams.get('period')).toBe('day');
        expect(parsed.searchParams.get('metric_type')).toBe('total_value');
        expect(until - since).toBeGreaterThan(0);
        expect(until - since).toBeLessThanOrEqual(30 * 86400);

        if (metric === 'views') {
          const val = viewResponses[viewSlices.length] ?? 0;
          viewSlices.push({ since, until });
          return new Response(
            JSON.stringify({ data: [{ name: 'views', total_value: { value: val } }] }),
            { status: 200 },
          );
        }
        if (metric === 'reach') {
          reachSlices.push({ since, until });
          return new Response(
            JSON.stringify({ data: [{ name: 'reach', total_value: { value: 4100 } }] }),
            { status: 200 },
          );
        }
      }
      return new Response('Not found', { status: 404 });
    }) as typeof fetch;

    const result = await collectAnalyticsSnapshots({
      platform: 'instagram',
      dateRange: '90d',
      env: BASE_ENV,
      fetchImpl: fakeFetch,
    });

    expect(result.ok).toBe(true);
    expect(result.dateRange).toBe('90d');
    expect(viewSlices).toHaveLength(3);
    // Verify non-overlapping contiguous slices
    expect(viewSlices[0].until).toBe(viewSlices[1].since);
    expect(viewSlices[1].until).toBe(viewSlices[2].since);
    expect(reachSlices).toHaveLength(1);
    expect(reachSlices[0].until - reachSlices[0].since).toBe(30 * 86400);
    expect(result.warnings).toHaveLength(1);
    expect(result.warnings[0]).toContain('Meta caps account reach queries at 30 days; 90d reach reflects the latest 30 days.');

    const findMetric = (name: string) => sb.snapshots.find((s) => s.metric_name === name);
    expect(findMetric('views')).toMatchObject({ metric_value: 3500, date_range: '90d' });
    expect(findMetric('reach')).toMatchObject({ metric_value: 4100, date_range: '90d' });
    expect(findMetric('account_views')).toBeUndefined();
  });

  it('short-circuits Instagram & Facebook per-post insights on missing permissions with zero wasted fallback retries', async () => {
    const sb = createSupabaseMock({
      accounts: [
        {
          id: 'ig-noperms',
          user_id: 'user-1',
          platform: 'instagram',
          platform_account_id: 'ig_noperms_1',
          account_name: 'No Perms IG',
          connection_status: 'connected',
        },
        {
          id: 'ig-post-noperms',
          user_id: 'user-1',
          platform: 'instagram',
          platform_account_id: 'ig_post_noperms_2',
          account_name: 'Post Denied IG',
          connection_status: 'connected',
        },
        {
          id: 'fb-noperms-posts',
          user_id: 'user-1',
          platform: 'facebook',
          platform_account_id: 'page_noperms_posts',
          account_name: 'No Perms FB',
          connection_status: 'connected',
        },
      ],
      tokens: {
        'ig-noperms': { access: 'ig-tok-1' },
        'ig-post-noperms': { access: 'ig-tok-2' },
        'fb-noperms-posts': { access: 'fb-tok-3' },
      },
      postPlatforms: {
        'ig-noperms': [
          { id: 'pp-ig-np-1', published_post_id: 'media_np_1' },
          { id: 'pp-ig-np-2', published_post_id: 'media_np_2' },
        ],
        'ig-post-noperms': [
          { id: 'pp-ig-pnp-1', published_post_id: 'media_pnp_1' },
          { id: 'pp-ig-pnp-2', published_post_id: 'media_pnp_2' },
        ],
        'fb-noperms-posts': [
          { id: 'pp-fb-np-1', published_post_id: 'fbpost_np_1' },
          { id: 'pp-fb-np-2', published_post_id: 'fbpost_np_2' },
        ],
      },
    });

    const requestedUrls: string[] = [];

    const fakeFetch: typeof fetch = (async (url: string | URL | Request, init?: RequestInit) => {
      const u = String(url);
      const sbRes = await sb.handleSupabase(u, init);
      if (sbRes) return sbRes;
      requestedUrls.push(u);

      if (u.endsWith('?fields=followers_count')) {
        return new Response(JSON.stringify({ followers_count: 500 }), { status: 200 });
      }
      if (u.includes('/ig_noperms_1/insights?')) {
        return new Response(
          JSON.stringify({ error: { code: 10, message: '(#10) Requires instagram_manage_insights permission' } }),
          { status: 403 },
        );
      }
      if (u.includes('/ig_post_noperms_2/insights?')) {
        return new Response(
          JSON.stringify({ error: { code: 100, message: 'Not enough followers: requires 100 followers' } }),
          { status: 400 },
        );
      }
      if (u.includes('/page_noperms_posts/insights?')) {
        return new Response(
          JSON.stringify({ error: { code: 200, message: 'Requires read_insights permission' } }),
          { status: 403 },
        );
      }
      if (u.includes('?fields=like_count,comments_count')) {
        return new Response(JSON.stringify({ like_count: 12, comments_count: 3 }), { status: 200 });
      }
      if (u.includes('?fields=shares,reactions.summary(total_count),comments.summary(total_count)')) {
        return new Response(
          JSON.stringify({ reactions: { summary: { total_count: 9 } }, comments: { summary: { total_count: 2 } } }),
          { status: 200 },
        );
      }
      if (u.includes('/media_pnp_1/insights?metric=views,reach,shares,saved') || u.includes('/media_pnp_2/insights?metric=views,reach,shares,saved')) {
        return new Response(
          JSON.stringify({ error: { code: 10, message: '(#10) Application does not have instagram_manage_insights' } }),
          { status: 403 },
        );
      }

      return new Response('Not found', { status: 404 });
    }) as typeof fetch;

    const result = await collectAnalyticsSnapshots({
      dateRange: '30d',
      env: BASE_ENV,
      fetchImpl: fakeFetch,
    });

    expect(result.ok).toBe(true);
    expect(result.collectedAccounts).toBe(3);

    // Account-level permission denial skips ALL per-post insights for ig-noperms and fb-noperms-posts
    expect(requestedUrls.filter((u) => u.includes('/media_np_') && u.includes('/insights'))).toHaveLength(0);
    expect(requestedUrls.filter((u) => u.includes('/fbpost_np_') && u.includes('/insights'))).toHaveLength(0);

    // Post-level permission denial NEVER triggers fallback retry (metric=views,reach,saved)
    expect(requestedUrls.filter((u) => u.includes('metric=views,reach,saved'))).toHaveLength(0);

    // Basic post metrics are still saved cleanly while denied insight metrics stay null
    expect(sb.snapshots.find((s) => s.post_platform_id === 'pp-ig-np-1' && s.metric_name === 'likes')?.metric_value).toBe(12);
    expect(sb.snapshots.find((s) => s.post_platform_id === 'pp-ig-np-1' && s.metric_name === 'views')?.metric_value).toBeNull();
    expect(sb.snapshots.find((s) => s.post_platform_id === 'pp-fb-np-1' && s.metric_name === 'likes')?.metric_value).toBe(9);
    expect(sb.snapshots.find((s) => s.post_platform_id === 'pp-fb-np-1' && s.metric_name === 'views')?.metric_value).toBeNull();
  });

  it('warns with read_insights on Facebook code 200/403, keeps empty insight series null, isolates failing accounts with scrubbed warnings, and defaults invalid dateRange to 30d', async () => {
    const sb = createSupabaseMock({
      accounts: [
        {
          id: 'fb-broken',
          user_id: 'user-1',
          platform: 'facebook',
          platform_account_id: 'page_broken',
          account_name: 'Broken Page',
          connection_status: 'connected',
        },
        {
          id: 'fb-noperms',
          user_id: 'user-1',
          platform: 'facebook',
          platform_account_id: 'page_noperms',
          account_name: 'No Insights Page',
          connection_status: 'connected',
        },
        {
          id: 'yt-empty-rows',
          user_id: 'user-1',
          platform: 'youtube',
          platform_account_id: 'UC_EMPTY',
          account_name: 'Empty YT',
          connection_status: 'connected',
        },
      ],
      tokens: {
        'fb-broken': { access: 'EAAbrokenSecretTokenValue1234567890' },
        'fb-noperms': { access: 'fb-ok-tok' },
        'yt-empty-rows': { access: 'yt-ok-tok' },
      },
    });

    const fakeFetch: typeof fetch = (async (url: string | URL | Request, init?: RequestInit) => {
      const u = String(url);
      const sbRes = await sb.handleSupabase(u, init);
      if (sbRes) return sbRes;

      if (u.includes('/page_broken?')) {
        return new Response(
          JSON.stringify({
            error: {
              code: 190,
              message: 'Invalid OAuth access token EAAbrokenSecretTokenValue1234567890',
            },
          }),
          { status: 401 },
        );
      }
      if (u === 'https://graph.facebook.com/v25.0/page_noperms?fields=followers_count') {
        return new Response(JSON.stringify({ id: 'page_noperms', followers_count: 120 }), { status: 200 });
      }
      if (u.startsWith('https://graph.facebook.com/v25.0/page_noperms/insights?')) {
        return new Response(
          JSON.stringify({
            error: { code: 200, message: 'Requires read_insights permission' },
          }),
          { status: 403 },
        );
      }
      if (u.startsWith('https://youtube.googleapis.com/youtube/v3/channels?')) {
        return new Response(
          JSON.stringify({
            items: [{ id: 'UC_EMPTY', statistics: { viewCount: '0', subscriberCount: '0', hiddenSubscriberCount: false } }],
          }),
          { status: 200 },
        );
      }
      if (u.startsWith('https://youtubeanalytics.googleapis.com/v2/reports?')) {
        return new Response(
          JSON.stringify({
            columnHeaders: [
              { name: 'views' },
              { name: 'likes' },
              { name: 'comments' },
              { name: 'shares' },
              { name: 'subscribersGained' },
              { name: 'subscribersLost' },
            ],
            rows: [],
          }),
          { status: 200 },
        );
      }

      return new Response('Not found', { status: 404 });
    }) as typeof fetch;

    const result = await collectAnalyticsSnapshots({
      dateRange: 'not-a-valid-range',
      env: BASE_ENV,
      fetchImpl: fakeFetch,
    });

    expect(result.ok).toBe(true);
    expect(result.dateRange).toBe('30d');
    expect(result.collectedAccounts).toBe(2);
    expect(result.warnings).toHaveLength(2);
    expect(result.warnings[0]).not.toContain('EAAbrokenSecretTokenValue1234567890');
    expect(result.warnings[0]).toContain('[REDACTED_META_TOKEN]');
    expect(result.warnings[1]).toMatch(/read_insights/i);

    // Legitimate 0 from API is preserved as 0, while empty Analytics v2 rows remain null (NOT 0!)
    const ytMetric = (name: string) =>
      sb.snapshots.find((s) => s.social_account_id === 'yt-empty-rows' && s.metric_name === name);
    expect(ytMetric('followers')?.metric_value).toBe(0);
    expect(ytMetric('lifetime_views')?.metric_value).toBe(0);
    expect(ytMetric('account_views')).toBeUndefined();
    expect(ytMetric('views')?.metric_value).toBeNull();
    expect(ytMetric('audience_growth')?.metric_value).toBeNull();
    expect(ytMetric('engagement')?.metric_value).toBeNull();
  });
});

describe('leadway-media-proxy Analytics internal HTTP endpoint', () => {
  let server: Server;
  let baseUrl: string;

  beforeAll(async () => {
    server = createMediaProxyServer({
      secret: PROXY_SECRET,
      webhookSecret: WEBHOOK_SECRET,
      collectAnalytics: async ({ userId, accountId, platform, dateRange }) => ({
        ok: true,
        collectedAccounts: 2,
        insertedSnapshots: 14,
        collectedAt: '2026-12-27T00:00:00.000Z',
        dateRange: dateRange ?? '30d',
        warnings: [],
        echo: { userId, accountId, platform },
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

  it('protects POST /media/internal/analytics-collect with HMAC and forwards payload when signed', async () => {
    const payload = {
      userId: 'user-1',
      accountId: 'acc-1',
      platform: 'youtube',
      dateRange: '7d',
    };
    const body = JSON.stringify(payload);

    const unauth = await fetch(`${baseUrl}/media/internal/analytics-collect`, {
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
    const okRes = await fetch(`${baseUrl}/media/internal/analytics-collect`, {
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
      collectedAccounts: 2,
      insertedSnapshots: 14,
      dateRange: '7d',
      warnings: [],
      echo: { userId: 'user-1', accountId: 'acc-1', platform: 'youtube' },
    });
  });
});
