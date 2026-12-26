import { describe, expect, it } from 'vitest';
import {
  INSIGHTS_RANGES,
  aggregateInsights,
  buildInsightsCsv,
  collectInsightsSchema,
  computeEngagementRate,
  insightsQuerySchema,
  parseNullableNumber,
  resolveDateWindow,
  sumNullable,
  summarizeCollectPayload,
} from '@/lib/insights/schema';

describe('insights query & collect schemas', () => {
  it('applies defaults and validates query & collect inputs', () => {
    expect(INSIGHTS_RANGES).toEqual(['today', '7d', '30d', '90d', 'custom']);
    expect(insightsQuerySchema.parse({})).toEqual({
      range: '30d',
      platform: 'all',
    });
    expect(
      insightsQuerySchema.parse({
        range: 'custom',
        from: '2026-12-01',
        to: '2026-12-26',
        platform: 'youtube',
        accountId: '11111111-1111-4111-8111-111111111111',
      }),
    ).toEqual({
      range: 'custom',
      from: '2026-12-01',
      to: '2026-12-26',
      platform: 'youtube',
      accountId: '11111111-1111-4111-8111-111111111111',
    });
    expect(() => insightsQuerySchema.parse({ from: '12/01/2026' })).toThrow();

    expect(collectInsightsSchema.parse({})).toEqual({ dateRange: '30d' });
    expect(
      collectInsightsSchema.parse({
        dateRange: '7d',
        platform: 'instagram',
        accountId: '11111111-1111-4111-8111-111111111111',
      }),
    ).toEqual({
      dateRange: '7d',
      platform: 'instagram',
      accountId: '11111111-1111-4111-8111-111111111111',
    });
  });
});

describe('resolveDateWindow', () => {
  const fixedNow = new Date('2026-12-26T15:30:00.000Z');

  it('resolves today, 7d, 30d, and 90d preset windows', () => {
    expect(resolveDateWindow({ range: 'today', now: fixedNow })).toEqual({
      ok: true,
      startIso: '2026-12-26T00:00:00.000Z',
      endIso: '2026-12-26T15:30:00.000Z',
      label: 'Today',
    });

    expect(resolveDateWindow({ range: '7d', now: fixedNow })).toEqual({
      ok: true,
      startIso: '2026-12-19T15:30:00.000Z',
      endIso: '2026-12-26T15:30:00.000Z',
      label: 'Last 7 days',
    });

    expect(resolveDateWindow({ range: '30d', now: fixedNow })).toEqual({
      ok: true,
      startIso: '2026-11-26T15:30:00.000Z',
      endIso: '2026-12-26T15:30:00.000Z',
      label: 'Last 30 days',
    });

    expect(resolveDateWindow({ range: '90d', now: fixedNow })).toEqual({
      ok: true,
      startIso: '2026-09-27T15:30:00.000Z',
      endIso: '2026-12-26T15:30:00.000Z',
      label: 'Last 90 days',
    });
  });

  it('resolves valid custom window and rejects invalid custom ranges', () => {
    expect(
      resolveDateWindow({
        range: 'custom',
        from: '2026-12-01',
        to: '2026-12-15',
        now: fixedNow,
      }),
    ).toEqual({
      ok: true,
      startIso: '2026-12-01T00:00:00.000Z',
      endIso: '2026-12-15T23:59:59.999Z',
      label: '2026-12-01 to 2026-12-15',
    });

    const missingDates = resolveDateWindow({ range: 'custom', now: fixedNow });
    expect(missingDates.ok).toBe(false);

    const badCalendarDate = resolveDateWindow({
      range: 'custom',
      from: '2026-02-30',
      to: '2026-03-01',
      now: fixedNow,
    });
    expect(badCalendarDate.ok).toBe(false);

    const inverted = resolveDateWindow({
      range: 'custom',
      from: '2026-12-20',
      to: '2026-12-10',
      now: fixedNow,
    });
    expect(inverted.ok).toBe(false);

    const exact366Days = resolveDateWindow({
      range: 'custom',
      from: '2024-01-01',
      to: '2024-12-31',
      now: fixedNow,
    });
    expect(exact366Days.ok).toBe(true);

    const tooLong = resolveDateWindow({
      range: 'custom',
      from: '2025-01-01',
      to: '2026-01-02',
      now: fixedNow,
    });
    expect(tooLong.ok).toBe(false);
  });

  it('respects IANA timeZone for today and custom windows and falls back safely to UTC on invalid zones', () => {
    // 2026-12-25T20:30:00Z is 2026-12-26 01:30 in Asia/Karachi (UTC+5)
    const lateUtcNow = new Date('2026-12-25T20:30:00.000Z');
    expect(
      resolveDateWindow({ range: 'today', now: lateUtcNow, timeZone: 'Asia/Karachi' }),
    ).toEqual({
      ok: true,
      startIso: '2026-12-25T19:00:00.000Z',
      endIso: '2026-12-25T20:30:00.000Z',
      label: 'Today',
    });

    expect(
      resolveDateWindow({
        range: 'custom',
        from: '2026-12-01',
        to: '2026-12-15',
        now: lateUtcNow,
        timeZone: 'Asia/Karachi',
      }),
    ).toEqual({
      ok: true,
      startIso: '2026-11-30T19:00:00.000Z',
      endIso: '2026-12-15T18:59:59.999Z',
      label: '2026-12-01 to 2026-12-15',
    });

    expect(
      resolveDateWindow({ range: 'today', now: lateUtcNow, timeZone: 'Invalid/Timezone' }),
    ).toEqual({
      ok: true,
      startIso: '2026-12-25T00:00:00.000Z',
      endIso: '2026-12-25T20:30:00.000Z',
      label: 'Today',
    });
  });
});

describe('nullable math & engagement rate helpers', () => {
  it('parses numbers and numeric strings without coercing missing values to zero', () => {
    expect(parseNullableNumber(0)).toBe(0);
    expect(parseNullableNumber(42.5)).toBe(42.5);
    expect(parseNullableNumber('0')).toBe(0);
    expect(parseNullableNumber(' 1234.5 ')).toBe(1234.5);
    expect(parseNullableNumber('-12')).toBe(-12);
    expect(parseNullableNumber(null)).toBeNull();
    expect(parseNullableNumber(undefined)).toBeNull();
    expect(parseNullableNumber('')).toBeNull();
    expect(parseNullableNumber('   ')).toBeNull();
    expect(parseNullableNumber('NaN')).toBeNull();
    expect(parseNullableNumber(Number.NaN)).toBeNull();
    expect(parseNullableNumber(Number.POSITIVE_INFINITY)).toBeNull();
  });

  it('sums finite numbers and returns null when all inputs are null/undefined', () => {
    expect(sumNullable([null, undefined])).toBeNull();
    expect(sumNullable([])).toBeNull();
    expect(sumNullable([0, null])).toBe(0);
    expect(sumNullable([10, 5, null])).toBe(15);
  });

  it('computes engagement rate with reach fallback and strict null guards', () => {
    expect(
      computeEngagementRate({
        views: 1000,
        reach: 800,
        likes: 40,
        comments: 10,
        shares: 5,
      }),
    ).toBe(5.5);

    expect(
      computeEngagementRate({
        views: 0,
        reach: null,
        likes: 10,
        comments: null,
        shares: null,
      }),
    ).toBeNull();

    expect(
      computeEngagementRate({
        views: 500,
        reach: 400,
        likes: null,
        comments: null,
        shares: null,
      }),
    ).toBeNull();

    expect(
      computeEngagementRate({
        views: null,
        reach: 250,
        likes: 15,
        comments: 5,
        shares: null,
      }),
    ).toBe(8);
  });
});

describe('aggregateInsights', () => {
  it('preserves strict nulls, prefers matching date_range for period metrics, groups multi-day trends, and ranks top posts', () => {
    const payload = aggregateInsights({
      range: '30d',
      windowLabel: 'Last 30 days',
      startIso: '2026-11-26T00:00:00.000Z',
      endIso: '2026-12-26T23:59:59.999Z',
      accounts: [
        { id: 'acc-yt', platform: 'youtube', account_name: 'Leadway YT', username: '@leadwayyt' },
        { id: 'acc-fb', platform: 'facebook', account_name: 'Leadway FB', username: '@leadwayfb' },
        { id: 'acc-ig', platform: 'instagram', account_name: 'Leadway IG', username: '@leadwayig' },
      ],
      snapshots: [
        // Day 1 account snapshots
        {
          social_account_id: 'acc-yt',
          post_platform_id: null,
          metric_name: 'followers',
          metric_value: '1000',
          collected_at: '2026-12-24T10:00:00.000Z',
          date_range: '30d',
        },
        {
          social_account_id: 'acc-yt',
          post_platform_id: null,
          metric_name: 'views',
          metric_value: '500',
          collected_at: '2026-12-24T10:00:00.000Z',
          date_range: '30d',
        },
        {
          social_account_id: 'acc-yt',
          post_platform_id: null,
          metric_name: 'engagement',
          metric_value: 25,
          collected_at: '2026-12-24T10:00:00.000Z',
          date_range: '30d',
        },
        // Day 2 account snapshots (latest for YT + FB + IG)
        {
          social_account_id: 'acc-yt',
          post_platform_id: null,
          metric_name: 'followers',
          metric_value: 1050,
          collected_at: '2026-12-25T10:00:00.000Z',
          date_range: '7d',
        },
        {
          social_account_id: 'acc-yt',
          post_platform_id: null,
          metric_name: 'account_views',
          metric_value: '50000',
          collected_at: '2026-12-25T10:00:00.000Z',
          date_range: 'lifetime',
        },
        {
          social_account_id: 'acc-yt',
          post_platform_id: null,
          metric_name: 'views',
          metric_value: 1200,
          collected_at: '2026-12-25T08:00:00.000Z',
          date_range: '30d',
        },
        // Newer snapshot with a DIFFERENT date_range should NOT override exact date_range='30d' for period metric
        {
          social_account_id: 'acc-yt',
          post_platform_id: null,
          metric_name: 'views',
          metric_value: 300,
          collected_at: '2026-12-25T12:00:00.000Z',
          date_range: '7d',
        },
        {
          social_account_id: 'acc-yt',
          post_platform_id: null,
          metric_name: 'likes',
          metric_value: 80,
          collected_at: '2026-12-25T08:00:00.000Z',
          date_range: '30d',
        },
        {
          social_account_id: 'acc-yt',
          post_platform_id: null,
          metric_name: 'audience_growth',
          metric_value: 50,
          collected_at: '2026-12-25T08:00:00.000Z',
          date_range: '30d',
        },
        // Facebook has followers + engagement, NO impressions, NO reach
        {
          social_account_id: 'acc-fb',
          post_platform_id: null,
          metric_name: 'followers',
          metric_value: 2000,
          collected_at: '2026-12-25T09:00:00.000Z',
          date_range: '30d',
        },
        {
          social_account_id: 'acc-fb',
          post_platform_id: null,
          metric_name: 'engagement',
          metric_value: 150,
          collected_at: '2026-12-25T09:00:00.000Z',
          date_range: '30d',
        },
        // Instagram has period reach='7d' (must NOT leak into 30d), and null views
        {
          social_account_id: 'acc-ig',
          post_platform_id: null,
          metric_name: 'followers',
          metric_value: 500,
          collected_at: '2026-12-25T11:00:00.000Z',
          date_range: 'lifetime',
        },
        {
          social_account_id: 'acc-ig',
          post_platform_id: null,
          metric_name: 'reach',
          metric_value: 400,
          collected_at: '2026-12-25T11:00:00.000Z',
          date_range: '7d',
        },
        {
          social_account_id: 'acc-ig',
          post_platform_id: null,
          metric_name: 'views',
          metric_value: null,
          collected_at: '2026-12-25T11:00:00.000Z',
          date_range: '30d',
        },
        // Post snapshots
        {
          social_account_id: 'acc-yt',
          post_platform_id: 'post-1',
          metric_name: 'views',
          metric_value: 200,
          collected_at: '2026-12-24T12:00:00.000Z',
          date_range: '30d',
        },
        {
          social_account_id: 'acc-yt',
          post_platform_id: 'post-1',
          metric_name: 'views',
          metric_value: 450,
          collected_at: '2026-12-25T12:00:00.000Z',
          date_range: '30d',
        },
        {
          social_account_id: 'acc-yt',
          post_platform_id: 'post-1',
          metric_name: 'likes',
          metric_value: 45,
          collected_at: '2026-12-25T12:00:00.000Z',
          date_range: '30d',
        },
        {
          social_account_id: 'acc-fb',
          post_platform_id: 'post-2',
          metric_name: 'views',
          metric_value: 900,
          collected_at: '2026-12-25T12:00:00.000Z',
          date_range: '30d',
        },
        {
          social_account_id: 'acc-fb',
          post_platform_id: 'post-2',
          metric_name: 'likes',
          metric_value: 90,
          collected_at: '2026-12-25T12:00:00.000Z',
          date_range: '30d',
        },
        {
          social_account_id: 'acc-ig',
          post_platform_id: 'post-3',
          metric_name: 'likes',
          metric_value: 30,
          collected_at: '2026-12-25T12:00:00.000Z',
          date_range: '30d',
        },
      ],
      publishedPosts: [
        {
          id: 'post-1',
          social_account_id: 'acc-yt',
          platform: 'youtube',
          title: 'Launch Video',
          caption: null,
          published_at: '2026-12-20T10:00:00.000Z',
          published_url: 'https://youtube.com/watch?v=1',
        },
        {
          id: 'post-2',
          social_account_id: 'acc-fb',
          platform: 'facebook',
          title: null,
          caption: 'Facebook launch post',
          published_at: '2026-12-21T10:00:00.000Z',
          published_url: 'https://facebook.com/post/2',
        },
        {
          id: 'post-3',
          social_account_id: 'acc-ig',
          platform: 'instagram',
          title: null,
          caption: null,
          content_name: 'IG Reel Drop',
          published_at: '2026-12-22T10:00:00.000Z',
          published_url: 'https://instagram.com/p/3',
        },
      ],
    });

    // Overall KPIs preserve strict null for completely unavailable metrics (no cross-range fallback)
    expect(payload.kpis).toEqual({
      followers: 3550,
      accountViews: 50000,
      views: 1200,
      reach: null,
      impressions: null,
      engagement: 175,
      likes: 80,
      comments: null,
      shares: null,
      audienceGrowth: 50,
    });
    expect(payload.lastCollectedAt).toBe('2026-12-25T12:00:00.000Z');

    // Account summaries
    const yt = payload.accounts.find((a) => a.accountId === 'acc-yt');
    const fb = payload.accounts.find((a) => a.accountId === 'acc-fb');
    const ig = payload.accounts.find((a) => a.accountId === 'acc-ig');
    expect(yt?.views).toBe(1200);
    expect(yt?.followers).toBe(1050);
    expect(yt?.accountViews).toBe(50000);
    expect(yt?.reach).toBeNull();
    expect(fb?.views).toBeNull();
    expect(fb?.engagement).toBe(150);
    expect(ig?.reach).toBeNull();
    expect(ig?.views).toBeNull();

    // Platform comparisons
    expect(payload.platforms).toEqual([
      {
        platform: 'youtube',
        accountCount: 1,
        followers: 1050,
        views: 1200,
        reach: null,
        engagement: 25,
        audienceGrowth: 50,
      },
      {
        platform: 'facebook',
        accountCount: 1,
        followers: 2000,
        views: null,
        reach: null,
        engagement: 150,
        audienceGrowth: null,
      },
      {
        platform: 'instagram',
        accountCount: 1,
        followers: 500,
        views: null,
        reach: null,
        engagement: null,
        audienceGrowth: null,
      },
    ]);

    // Multi-day trends sorted ascending
    expect(payload.trends).toEqual([
      {
        date: '2026-12-24',
        views: 500,
        engagement: 25,
        followers: 1000,
        audienceGrowth: null,
      },
      {
        date: '2026-12-25',
        views: 1200,
        engagement: 150,
        followers: 3550,
        audienceGrowth: 50,
      },
    ]);

    // Top posts ranked by views desc (nulls last), then likes desc, then publishedAt desc
    expect(payload.topPosts.map((p) => p.postPlatformId)).toEqual(['post-2', 'post-1', 'post-3']);
    expect(payload.topPosts[0]).toMatchObject({
      postPlatformId: 'post-2',
      title: 'Facebook launch post',
      views: 900,
      likes: 90,
      engagementRate: 10,
    });
    expect(payload.topPosts[1]).toMatchObject({
      postPlatformId: 'post-1',
      title: 'Launch Video',
      views: 450,
      likes: 45,
      engagementRate: 10,
    });
    expect(payload.topPosts[2]).toMatchObject({
      postPlatformId: 'post-3',
      title: 'IG Reel Drop',
      views: null,
      likes: 30,
      engagementRate: null,
    });
  });

  it('never falls back to 30d period metrics when range is today, 7d, or custom while keeping lifetime followers', () => {
    const baseSnapshots = [
      {
        social_account_id: 'acc-fb',
        post_platform_id: null,
        metric_name: 'followers',
        metric_value: 2400,
        collected_at: '2026-12-25T10:00:00.000Z',
        date_range: 'lifetime',
      },
      {
        social_account_id: 'acc-fb',
        post_platform_id: null,
        metric_name: 'account_views',
        metric_value: 9900,
        collected_at: '2026-12-25T10:00:00.000Z',
        date_range: '30d',
      },
      {
        social_account_id: 'acc-fb',
        post_platform_id: null,
        metric_name: 'views',
        metric_value: 8100,
        collected_at: '2026-12-25T10:00:00.000Z',
        date_range: '30d',
      },
      {
        social_account_id: 'acc-fb',
        post_platform_id: null,
        metric_name: 'engagement',
        metric_value: 450,
        collected_at: '2026-12-25T10:00:00.000Z',
        date_range: '30d',
      },
      {
        social_account_id: 'acc-fb',
        post_platform_id: null,
        metric_name: 'audience_growth',
        metric_value: 60,
        collected_at: '2026-12-25T10:00:00.000Z',
        date_range: '30d',
      },
    ];

    for (const range of ['today', '7d', 'custom'] as const) {
      const payload = aggregateInsights({
        range,
        windowLabel: range,
        startIso: '2026-12-25T00:00:00.000Z',
        endIso: '2026-12-25T23:59:59.999Z',
        accounts: [
          { id: 'acc-fb', platform: 'facebook', account_name: 'Leadway FB', username: null },
        ],
        snapshots: baseSnapshots,
        publishedPosts: [],
      });

      expect(payload.kpis.followers).toBe(2400);
      expect(payload.kpis.accountViews).toBeNull();
      expect(payload.kpis.views).toBeNull();
      expect(payload.kpis.engagement).toBeNull();
      expect(payload.kpis.audienceGrowth).toBeNull();
      expect(payload.trends).toEqual([
        {
          date: '2026-12-25',
          views: null,
          engagement: null,
          followers: 2400,
          audienceGrowth: null,
        },
      ]);
    }
  });

  it('overwrites prior numeric snapshot with explicit newer null in matching range, preserves 0, and ignores other-range null', () => {
    const payload = aggregateInsights({
      range: '30d',
      windowLabel: 'Last 30 days',
      startIso: '2026-11-26T00:00:00.000Z',
      endIso: '2026-12-26T23:59:59.999Z',
      accounts: [
        { id: 'acc-1', platform: 'youtube', account_name: 'YT', username: null },
      ],
      snapshots: [
        // Matching 30d views overwritten by explicit newer null
        {
          social_account_id: 'acc-1',
          post_platform_id: null,
          metric_name: 'views',
          metric_value: 1500,
          collected_at: '2026-12-25T08:00:00.000Z',
          date_range: '30d',
        },
        {
          social_account_id: 'acc-1',
          post_platform_id: null,
          metric_name: 'views',
          metric_value: null,
          collected_at: '2026-12-25T10:00:00.000Z',
          date_range: '30d',
        },
        // Matching 30d engagement NOT wiped by newer 'today' null
        {
          social_account_id: 'acc-1',
          post_platform_id: null,
          metric_name: 'engagement',
          metric_value: 320,
          collected_at: '2026-12-25T08:00:00.000Z',
          date_range: '30d',
        },
        {
          social_account_id: 'acc-1',
          post_platform_id: null,
          metric_name: 'engagement',
          metric_value: null,
          collected_at: '2026-12-25T11:00:00.000Z',
          date_range: 'today',
        },
        // Genuine 0 stays 0
        {
          social_account_id: 'acc-1',
          post_platform_id: null,
          metric_name: 'likes',
          metric_value: 0,
          collected_at: '2026-12-25T09:00:00.000Z',
          date_range: '30d',
        },
      ],
      publishedPosts: [],
    });

    expect(payload.kpis.views).toBeNull();
    expect(payload.kpis.engagement).toBe(320);
    expect(payload.kpis.likes).toBe(0);
  });

  it('groups trend points by local calendar day in the specified timeZone', () => {
    const payload = aggregateInsights({
      range: '30d',
      windowLabel: 'Last 30 days',
      startIso: '2026-11-26T00:00:00.000Z',
      endIso: '2026-12-26T23:59:59.999Z',
      timeZone: 'Asia/Karachi',
      accounts: [
        { id: 'acc-1', platform: 'youtube', account_name: 'YT', username: null },
      ],
      snapshots: [
        // 2026-12-25T18:30:00Z -> 2026-12-25 23:30 PKT (Dec 25)
        {
          social_account_id: 'acc-1',
          post_platform_id: null,
          metric_name: 'views',
          metric_value: 100,
          collected_at: '2026-12-25T18:30:00.000Z',
          date_range: '30d',
        },
        // 2026-12-25T20:00:00Z -> 2026-12-26 01:00 PKT (Dec 26)
        {
          social_account_id: 'acc-1',
          post_platform_id: null,
          metric_name: 'views',
          metric_value: 250,
          collected_at: '2026-12-25T20:00:00.000Z',
          date_range: '30d',
        },
      ],
      publishedPosts: [],
    });

    expect(payload.trends).toEqual([
      { date: '2026-12-25', views: 100, engagement: null, followers: null, audienceGrowth: null },
      { date: '2026-12-26', views: 250, engagement: null, followers: null, audienceGrowth: null },
    ]);
  });
});

describe('buildInsightsCsv', () => {
  it('neutralizes formula injection, renders nulls as empty cells, and escapes commas and quotes', () => {
    const csv = buildInsightsCsv({
      range: '30d',
      windowLabel: 'Last 30 days',
      startIso: '2026-11-26T00:00:00.000Z',
      endIso: '2026-12-26T23:59:59.999Z',
      lastCollectedAt: '2026-12-26T12:00:00.000Z',
      kpis: {
        followers: 100,
        accountViews: null,
        views: 500,
        reach: null,
        impressions: null,
        engagement: null,
        likes: null,
        comments: null,
        shares: null,
        audienceGrowth: -5,
      },
      accounts: [
        {
          accountId: 'acc-1',
          platform: 'youtube',
          accountName: 'Leadway, "Main"',
          username: '@leadway',
          followers: 100,
          accountViews: null,
          views: 500,
          reach: null,
          impressions: null,
          engagement: null,
          likes: null,
          comments: null,
          shares: null,
          audienceGrowth: -5,
          lastCollectedAt: '2026-12-26T12:00:00.000Z',
        },
      ],
      platforms: [],
      trends: [],
      topPosts: [
        {
          postPlatformId: 'post-1',
          title: '=SUM(A1:A10)',
          platform: 'youtube',
          accountName: '+Malicious',
          publishedAt: '2026-12-20T00:00:00.000Z',
          publishedUrl: 'https://youtube.com/watch?v=abc',
          views: 250,
          likes: 25,
          comments: null,
          shares: null,
          reach: null,
          impressions: null,
          engagementRate: 10,
          lastCollectedAt: '2026-12-26T12:00:00.000Z',
        },
        {
          postPlatformId: 'post-2',
          title: '  =SUM(A1)',
          platform: 'instagram',
          accountName: 'Leadway IG',
          publishedAt: '2026-12-21T00:00:00.000Z',
          publishedUrl: 'javascript:alert(1)',
          views: 100,
          likes: 5,
          comments: null,
          shares: null,
          reach: null,
          impressions: null,
          engagementRate: 5,
          lastCollectedAt: '2026-12-26T12:00:00.000Z',
        },
      ],
    });

    const lines = csv.split('\r\n');
    expect(lines[0]).toBe(
      'Record Type,Platform,Account,Post Title,Published At,Followers,Views,Reach,Impressions,Engagement,Likes,Comments,Shares,Audience Growth,Engagement Rate (%),URL',
    );
    expect(lines[1]).toBe('account,youtube,"Leadway, ""Main""",,,100,500,,,,,,,-5,,');
    expect(lines[2]).toBe(
      "post,youtube,'+Malicious,'=SUM(A1:A10),2026-12-20T00:00:00.000Z,,250,,,,25,,,,10,https://youtube.com/watch?v=abc",
    );
    expect(lines[3]).toBe(
      "post,instagram,Leadway IG,'  =SUM(A1),2026-12-21T00:00:00.000Z,,100,,,,5,,,,5,",
    );
  });
});

describe('summarizeCollectPayload', () => {
  it('formats collection counts and extracts warnings cleanly', () => {
    expect(summarizeCollectPayload(null)).toEqual({
      message: 'Analytics collection completed.',
      warnings: [],
    });

    expect(
      summarizeCollectPayload({
        collectedAccounts: 3,
        insertedSnapshots: 24,
        measuredPosts: 5,
        warnings: ['IG account under 100 followers', { message: 'Missing read_insights scope' }],
      }),
    ).toEqual({
      message: 'Collected 3 account(s): 24 snapshot(s), 5 post(s).',
      warnings: ['IG account under 100 followers', 'Missing read_insights scope'],
    });
  });
});
