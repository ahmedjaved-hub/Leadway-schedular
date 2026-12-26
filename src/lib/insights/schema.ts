import { z } from 'zod';
import { zonedLocalToUtcIso } from '@/lib/posts/time';
import { isSafeHttpUrl } from '@/lib/inbox/schema';

export const INSIGHTS_RANGES = ['today', '7d', '30d', '90d', 'custom'] as const;
export type InsightsRange = (typeof INSIGHTS_RANGES)[number];
export type InsightsPlatform = 'youtube' | 'facebook' | 'instagram';

const DATE_ONLY_REGEX = /^\d{4}-\d{2}-\d{2}$/;
const DAY_MS = 86_400_000;
const MAX_CUSTOM_DAYS = 366;
const PLATFORMS_ORDER: readonly InsightsPlatform[] = ['youtube', 'facebook', 'instagram'];
const POINT_IN_TIME_METRICS = new Set(['followers']);

export const insightsQuerySchema = z.object({
  range: z.enum(INSIGHTS_RANGES).default('30d'),
  from: z.string().regex(DATE_ONLY_REGEX).optional(),
  to: z.string().regex(DATE_ONLY_REGEX).optional(),
  platform: z.enum(['all', 'youtube', 'facebook', 'instagram']).default('all'),
  accountId: z.string().uuid().optional(),
});

export const collectInsightsSchema = z.object({
  dateRange: z.enum(['today', '7d', '30d', '90d']).optional().default('30d'),
  platform: z.enum(['youtube', 'facebook', 'instagram']).optional(),
  accountId: z.string().uuid().optional(),
});

export interface AccountMetricSummary {
  accountId: string;
  platform: InsightsPlatform;
  accountName: string;
  username: string | null;
  followers: number | null;
  accountViews: number | null;
  views: number | null;
  reach: number | null;
  impressions: number | null;
  engagement: number | null;
  likes: number | null;
  comments: number | null;
  shares: number | null;
  audienceGrowth: number | null;
  lastCollectedAt: string | null;
}

export interface PlatformMetricComparison {
  platform: InsightsPlatform;
  accountCount: number;
  followers: number | null;
  views: number | null;
  reach: number | null;
  engagement: number | null;
  audienceGrowth: number | null;
}

export interface PostMetricRow {
  postPlatformId: string;
  title: string;
  platform: InsightsPlatform;
  accountName: string;
  publishedAt: string | null;
  publishedUrl: string | null;
  views: number | null;
  likes: number | null;
  comments: number | null;
  shares: number | null;
  reach: number | null;
  impressions: number | null;
  engagementRate: number | null;
  lastCollectedAt: string | null;
}

export interface TrendPoint {
  date: string;
  views: number | null;
  engagement: number | null;
  followers: number | null;
  audienceGrowth: number | null;
}

export interface InsightsPayload {
  range: InsightsRange;
  windowLabel: string;
  startIso: string;
  endIso: string;
  lastCollectedAt: string | null;
  kpis: {
    followers: number | null;
    accountViews: number | null;
    views: number | null;
    reach: number | null;
    impressions: number | null;
    engagement: number | null;
    likes: number | null;
    comments: number | null;
    shares: number | null;
    audienceGrowth: number | null;
  };
  accounts: AccountMetricSummary[];
  platforms: PlatformMetricComparison[];
  trends: TrendPoint[];
  topPosts: PostMetricRow[];
}

function normalizeTimeZone(timeZone?: string): string {
  const candidate = timeZone?.trim();
  if (!candidate) return 'UTC';
  try {
    new Intl.DateTimeFormat('en-CA', { timeZone: candidate });
    return candidate;
  } catch {
    return 'UTC';
  }
}

function createDayFormatter(timeZone: string): Intl.DateTimeFormat {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  });
}

function parseUtcDateOnly(value: string): Date | null {
  if (!DATE_ONLY_REGEX.test(value)) return null;
  const [y, m, d] = value.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) {
    return null;
  }
  return dt;
}

export function resolveDateWindow(params: {
  range: InsightsRange;
  from?: string;
  to?: string;
  now?: Date;
  timeZone?: string;
}): { ok: true; startIso: string; endIso: string; label: string } | { ok: false; error: string } {
  const now = params.now ?? new Date();
  const timeZone = normalizeTimeZone(params.timeZone);

  if (params.range === 'today') {
    const todayLocal = createDayFormatter(timeZone).format(now);
    const startIso = zonedLocalToUtcIso(`${todayLocal}T00:00`, timeZone);
    return {
      ok: true,
      startIso,
      endIso: now.toISOString(),
      label: 'Today',
    };
  }

  if (params.range === '7d' || params.range === '30d' || params.range === '90d') {
    const days = params.range === '7d' ? 7 : params.range === '30d' ? 30 : 90;
    return {
      ok: true,
      startIso: new Date(now.getTime() - days * DAY_MS).toISOString(),
      endIso: now.toISOString(),
      label: `Last ${days} days`,
    };
  }

  const from = params.from?.trim();
  const to = params.to?.trim();
  if (!from || !to) {
    return { ok: false, error: 'Custom range requires both from and to dates (YYYY-MM-DD).' };
  }

  const fromDt = parseUtcDateOnly(from);
  const toDt = parseUtcDateOnly(to);
  if (!fromDt || !toDt) {
    return { ok: false, error: 'Custom dates must be valid YYYY-MM-DD calendar dates.' };
  }
  if (fromDt.getTime() > toDt.getTime()) {
    return { ok: false, error: 'Start date must be on or before end date.' };
  }

  const spanDays = Math.floor((toDt.getTime() - fromDt.getTime()) / DAY_MS) + 1;
  if (spanDays > MAX_CUSTOM_DAYS) {
    return { ok: false, error: `Custom date range cannot exceed ${MAX_CUSTOM_DAYS} days.` };
  }

  const startIso = zonedLocalToUtcIso(`${from}T00:00`, timeZone);
  const endBaseIso = zonedLocalToUtcIso(`${to}T23:59`, timeZone);
  const endIso = new Date(Date.parse(endBaseIso) + 59_999).toISOString();

  return {
    ok: true,
    startIso,
    endIso,
    label: `${from} to ${to}`,
  };
}

export function parseNullableNumber(v: unknown): number | null {
  if (typeof v === 'number') {
    return Number.isFinite(v) ? v : null;
  }
  if (typeof v === 'string') {
    const trimmed = v.trim();
    if (!trimmed) return null;
    const parsed = Number(trimmed);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

export function sumNullable(values: Array<number | null | undefined>): number | null {
  let total = 0;
  let hasValue = false;
  for (const value of values) {
    if (typeof value === 'number' && Number.isFinite(value)) {
      total += value;
      hasValue = true;
    }
  }
  return hasValue ? total : null;
}

export function computeEngagementRate(metrics: {
  views: number | null;
  reach: number | null;
  likes: number | null;
  comments: number | null;
  shares: number | null;
}): number | null {
  const eng = sumNullable([metrics.likes, metrics.comments, metrics.shares]);
  const denom =
    metrics.views !== null && Number.isFinite(metrics.views) && metrics.views > 0
      ? metrics.views
      : metrics.reach !== null && Number.isFinite(metrics.reach) && metrics.reach > 0
        ? metrics.reach
        : null;
  if (eng === null || denom === null) return null;
  return Math.round((eng / denom) * 10000) / 100;
}

interface SnapshotCandidate {
  value: number | null;
  collectedAt: string;
}

function isLaterIso(candidate: string, current: string): boolean {
  const candMs = Date.parse(candidate);
  const currMs = Date.parse(current);
  if (Number.isFinite(candMs) && Number.isFinite(currMs) && candMs !== currMs) {
    return candMs > currMs;
  }
  return candidate > current;
}

function pickLaterIso(a: string | null, b: string | null): string | null {
  if (!a) return b;
  if (!b) return a;
  return isLaterIso(b, a) ? b : a;
}

function recordLatest(
  map: Map<string, SnapshotCandidate>,
  key: string,
  value: number | null,
  collectedAt: string,
): void {
  const existing = map.get(key);
  if (!existing || isLaterIso(collectedAt, existing.collectedAt)) {
    map.set(key, { value, collectedAt });
  }
}

interface MetricBuckets {
  exact: Map<string, SnapshotCandidate>;
  lifetime: Map<string, SnapshotCandidate>;
  any: Map<string, SnapshotCandidate>;
}

function getOrCreateBuckets(
  store: Map<string, MetricBuckets>,
  id: string,
): MetricBuckets {
  let buckets = store.get(id);
  if (!buckets) {
    buckets = { exact: new Map(), lifetime: new Map(), any: new Map() };
    store.set(id, buckets);
  }
  return buckets;
}

function readBucketMetric(buckets: MetricBuckets | undefined, metricName: string): number | null {
  if (!buckets) return null;
  if (POINT_IN_TIME_METRICS.has(metricName)) {
    return buckets.any.get(metricName)?.value ?? null;
  }
  const exact = buckets.exact.get(metricName);
  if (exact) return exact.value;
  const lifetime = buckets.lifetime.get(metricName);
  if (lifetime) return lifetime.value;
  return null;
}

function resolvePostTitle(post: {
  title: string | null;
  caption: string | null;
  content_name?: string | null;
}): string {
  const title = post.title?.trim();
  if (title) return title;
  const contentName = post.content_name?.trim();
  if (contentName) return contentName;
  const caption = post.caption?.trim();
  if (caption) return caption.length > 80 ? `${caption.slice(0, 77)}...` : caption;
  return 'Untitled post';
}

function compareNullableNumberDesc(a: number | null, b: number | null): number {
  if (a === null && b === null) return 0;
  if (a === null) return 1;
  if (b === null) return -1;
  return b - a;
}

function compareNullableIsoDesc(a: string | null, b: string | null): number {
  if (!a && !b) return 0;
  if (!a) return 1;
  if (!b) return -1;
  const ta = Date.parse(a);
  const tb = Date.parse(b);
  if (Number.isFinite(ta) && Number.isFinite(tb) && ta !== tb) {
    return tb - ta;
  }
  return b.localeCompare(a);
}

export function aggregateInsights(input: {
  range: InsightsRange;
  windowLabel: string;
  startIso: string;
  endIso: string;
  timeZone?: string;
  accounts: Array<{
    id: string;
    platform: InsightsPlatform;
    account_name: string;
    username: string | null;
  }>;
  snapshots: Array<{
    social_account_id: string;
    post_platform_id: string | null;
    metric_name: string;
    metric_value: number | string | null;
    collected_at: string;
    date_range: string;
  }>;
  publishedPosts: Array<{
    id: string;
    social_account_id: string;
    platform: InsightsPlatform;
    title: string | null;
    caption: string | null;
    published_at: string | null;
    published_url: string | null;
    content_name?: string | null;
  }>;
}): InsightsPayload {
  const timeZone = normalizeTimeZone(input.timeZone);
  const dayFormatter = createDayFormatter(timeZone);
  const accountById = new Map(input.accounts.map((a) => [a.id, a]));
  const postIds = new Set(input.publishedPosts.map((p) => p.id));

  const accountBuckets = new Map<string, MetricBuckets>();
  const accountLastCollected = new Map<string, string>();
  const dayBuckets = new Map<string, Map<string, MetricBuckets>>();
  const postSnapshots = new Map<string, Map<string, SnapshotCandidate>>();
  const postLastCollected = new Map<string, string>();
  let overallLastCollected: string | null = null;

  for (const snap of input.snapshots) {
    const value = parseNullableNumber(snap.metric_value);

    if (snap.post_platform_id === null) {
      if (!accountById.has(snap.social_account_id)) continue;

      overallLastCollected = pickLaterIso(overallLastCollected, snap.collected_at);
      accountLastCollected.set(
        snap.social_account_id,
        pickLaterIso(accountLastCollected.get(snap.social_account_id) ?? null, snap.collected_at)!,
      );

      const acct = getOrCreateBuckets(accountBuckets, snap.social_account_id);
      recordLatest(acct.any, snap.metric_name, value, snap.collected_at);
      if (snap.date_range === 'lifetime') {
        recordLatest(acct.lifetime, snap.metric_name, value, snap.collected_at);
      }
      if (snap.date_range === input.range) {
        recordLatest(acct.exact, snap.metric_name, value, snap.collected_at);
      }

      if (POINT_IN_TIME_METRICS.has(snap.metric_name) || snap.date_range === input.range) {
        const collectedDate = new Date(snap.collected_at);
        const day = Number.isNaN(collectedDate.getTime())
          ? snap.collected_at.slice(0, 10)
          : dayFormatter.format(collectedDate);
        if (DATE_ONLY_REGEX.test(day)) {
          let accountsForDay = dayBuckets.get(day);
          if (!accountsForDay) {
            accountsForDay = new Map();
            dayBuckets.set(day, accountsForDay);
          }
          const dayAcct = getOrCreateBuckets(accountsForDay, snap.social_account_id);
          recordLatest(dayAcct.any, snap.metric_name, value, snap.collected_at);
          if (snap.date_range === input.range) {
            recordLatest(dayAcct.exact, snap.metric_name, value, snap.collected_at);
          }
        }
      }
    } else if (postIds.has(snap.post_platform_id)) {
      overallLastCollected = pickLaterIso(overallLastCollected, snap.collected_at);
      postLastCollected.set(
        snap.post_platform_id,
        pickLaterIso(postLastCollected.get(snap.post_platform_id) ?? null, snap.collected_at)!,
      );

      let postMap = postSnapshots.get(snap.post_platform_id);
      if (!postMap) {
        postMap = new Map();
        postSnapshots.set(snap.post_platform_id, postMap);
      }
      recordLatest(postMap, snap.metric_name, value, snap.collected_at);
    }
  }

  const accounts: AccountMetricSummary[] = input.accounts.map((acct) => {
    const buckets = accountBuckets.get(acct.id);
    return {
      accountId: acct.id,
      platform: acct.platform,
      accountName: acct.account_name,
      username: acct.username,
      followers: readBucketMetric(buckets, 'followers'),
      accountViews: readBucketMetric(buckets, 'account_views'),
      views: readBucketMetric(buckets, 'views'),
      reach: readBucketMetric(buckets, 'reach'),
      impressions: readBucketMetric(buckets, 'impressions'),
      engagement: readBucketMetric(buckets, 'engagement'),
      likes: readBucketMetric(buckets, 'likes'),
      comments: readBucketMetric(buckets, 'comments'),
      shares: readBucketMetric(buckets, 'shares'),
      audienceGrowth: readBucketMetric(buckets, 'audience_growth'),
      lastCollectedAt: accountLastCollected.get(acct.id) ?? null,
    };
  });

  const kpis = {
    followers: sumNullable(accounts.map((a) => a.followers)),
    accountViews: sumNullable(accounts.map((a) => a.accountViews)),
    views: sumNullable(accounts.map((a) => a.views)),
    reach: sumNullable(accounts.map((a) => a.reach)),
    impressions: sumNullable(accounts.map((a) => a.impressions)),
    engagement: sumNullable(accounts.map((a) => a.engagement)),
    likes: sumNullable(accounts.map((a) => a.likes)),
    comments: sumNullable(accounts.map((a) => a.comments)),
    shares: sumNullable(accounts.map((a) => a.shares)),
    audienceGrowth: sumNullable(accounts.map((a) => a.audienceGrowth)),
  };

  const platforms: PlatformMetricComparison[] = [];
  for (const platform of PLATFORMS_ORDER) {
    const group = accounts.filter((a) => a.platform === platform);
    if (group.length === 0) continue;
    platforms.push({
      platform,
      accountCount: group.length,
      followers: sumNullable(group.map((a) => a.followers)),
      views: sumNullable(group.map((a) => a.views)),
      reach: sumNullable(group.map((a) => a.reach)),
      engagement: sumNullable(group.map((a) => a.engagement)),
      audienceGrowth: sumNullable(group.map((a) => a.audienceGrowth)),
    });
  }

  const trends: TrendPoint[] = Array.from(dayBuckets.entries())
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([date, accountsForDay]) => {
      const bucketList = Array.from(accountsForDay.values());
      return {
        date,
        views: sumNullable(bucketList.map((b) => b.exact.get('views')?.value ?? null)),
        engagement: sumNullable(bucketList.map((b) => b.exact.get('engagement')?.value ?? null)),
        followers: sumNullable(bucketList.map((b) => readBucketMetric(b, 'followers'))),
        audienceGrowth: sumNullable(
          bucketList.map((b) => b.exact.get('audience_growth')?.value ?? null),
        ),
      };
    });

  const topPosts: PostMetricRow[] = input.publishedPosts
    .map((post) => {
      const metrics = postSnapshots.get(post.id);
      const views = metrics?.get('views')?.value ?? null;
      const likes = metrics?.get('likes')?.value ?? null;
      const comments = metrics?.get('comments')?.value ?? null;
      const shares = metrics?.get('shares')?.value ?? null;
      const reach = metrics?.get('reach')?.value ?? null;
      const impressions = metrics?.get('impressions')?.value ?? null;

      return {
        postPlatformId: post.id,
        title: resolvePostTitle(post),
        platform: post.platform,
        accountName: accountById.get(post.social_account_id)?.account_name ?? 'Unknown account',
        publishedAt: post.published_at,
        publishedUrl: post.published_url,
        views,
        likes,
        comments,
        shares,
        reach,
        impressions,
        engagementRate: computeEngagementRate({ views, reach, likes, comments, shares }),
        lastCollectedAt: postLastCollected.get(post.id) ?? null,
      };
    })
    .sort(
      (a, b) =>
        compareNullableNumberDesc(a.views, b.views) ||
        compareNullableNumberDesc(a.likes, b.likes) ||
        compareNullableIsoDesc(a.publishedAt, b.publishedAt),
    );

  return {
    range: input.range,
    windowLabel: input.windowLabel,
    startIso: input.startIso,
    endIso: input.endIso,
    lastCollectedAt: overallLastCollected,
    kpis,
    accounts,
    platforms,
    trends,
    topPosts,
  };
}

const CSV_HEADERS = [
  'Record Type',
  'Platform',
  'Account',
  'Post Title',
  'Published At',
  'Followers',
  'Views',
  'Reach',
  'Impressions',
  'Engagement',
  'Likes',
  'Comments',
  'Shares',
  'Audience Growth',
  'Engagement Rate (%)',
  'URL',
] as const;

const FORMULA_PREFIX_REGEX = /^\s*[=+\-@\t\r\n]/;

function formatCsvCell(value: string | number | null | undefined): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'number') {
    return Number.isFinite(value) ? String(value) : '';
  }
  const safe = FORMULA_PREFIX_REGEX.test(value) ? `'${value}` : value;
  if (/[",\r\n]/.test(safe)) {
    return `"${safe.replace(/"/g, '""')}"`;
  }
  return safe;
}

export function buildInsightsCsv(payload: InsightsPayload): string {
  const rows: Array<Array<string | number | null>> = [
    [...CSV_HEADERS],
    ...payload.accounts.map((a) => [
      'account',
      a.platform,
      a.accountName,
      '',
      '',
      a.followers,
      a.views,
      a.reach,
      a.impressions,
      a.engagement,
      a.likes,
      a.comments,
      a.shares,
      a.audienceGrowth,
      null,
      '',
    ]),
    ...payload.topPosts.map((p) => [
      'post',
      p.platform,
      p.accountName,
      p.title,
      p.publishedAt ?? '',
      null,
      p.views,
      p.reach,
      p.impressions,
      null,
      p.likes,
      p.comments,
      p.shares,
      null,
      p.engagementRate,
      isSafeHttpUrl(p.publishedUrl) ? p.publishedUrl!.trim() : '',
    ]),
  ];

  return rows.map((row) => row.map(formatCsvCell).join(',')).join('\r\n');
}

function firstFiniteNumber(...values: unknown[]): number | null {
  for (const value of values) {
    if (typeof value === 'number' && Number.isFinite(value)) {
      return value;
    }
  }
  return null;
}

export function summarizeCollectPayload(
  body: Record<string, unknown> | null,
): { message: string; warnings: string[] } {
  if (!body || typeof body !== 'object') {
    return { message: 'Analytics collection completed.', warnings: [] };
  }

  const accountsCount = firstFiniteNumber(
    body.collectedAccounts,
    body.syncedAccounts,
    body.accountsProcessed,
    body.accounts,
  );
  const snapshotsCount = firstFiniteNumber(
    body.insertedSnapshots,
    body.upsertedSnapshots,
    body.snapshotsWritten,
    body.snapshots,
  );
  const postsCount = firstFiniteNumber(body.measuredPosts, body.postsMeasured, body.posts);

  const warnings: string[] = [];
  if (Array.isArray(body.warnings)) {
    for (const item of body.warnings) {
      if (typeof item === 'string' && item.trim()) {
        warnings.push(item.trim());
      } else if (
        item &&
        typeof item === 'object' &&
        typeof (item as { message?: unknown }).message === 'string'
      ) {
        const msg = (item as { message: string }).message.trim();
        if (msg) warnings.push(msg);
      }
    }
  }

  const detailParts: string[] = [];
  if (snapshotsCount !== null) detailParts.push(`${snapshotsCount} snapshot(s)`);
  if (postsCount !== null) detailParts.push(`${postsCount} post(s)`);

  let message: string;
  if (accountsCount !== null && detailParts.length > 0) {
    message = `Collected ${accountsCount} account(s): ${detailParts.join(', ')}.`;
  } else if (accountsCount !== null) {
    message = `Collected ${accountsCount} account(s).`;
  } else if (detailParts.length > 0) {
    message = `Collected ${detailParts.join(', ')}.`;
  } else {
    message = 'Analytics collection completed.';
  }

  return { message, warnings };
}
