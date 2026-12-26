import type { createServerSupabaseClient } from '@/lib/supabase/server';
import { redactSensitive } from '@/lib/security/redaction';
import {
  aggregateInsights,
  resolveDateWindow,
  type InsightsPayload,
  type InsightsPlatform,
  type InsightsRange,
} from '@/lib/insights/schema';

export interface InsightsQueryInput {
  range: InsightsRange;
  from?: string;
  to?: string;
  platform: 'all' | InsightsPlatform;
  accountId?: string;
}

export interface AvailableInsightAccount {
  id: string;
  platform: InsightsPlatform;
  account_name: string;
  username: string | null;
  connection_status: string;
}

interface SnapshotQueryRow {
  social_account_id: string;
  post_platform_id: string | null;
  metric_name: string;
  metric_value: number | string | null;
  collected_at: string;
  date_range: string;
}

interface PostPlatformJoinedRow {
  id: string;
  social_account_id: string;
  platform: InsightsPlatform;
  title: string | null;
  caption: string | null;
  published_at: string | null;
  published_url: string | null;
  scheduled_posts?: unknown;
}

export type LoadInsightsResult =
  | {
      ok: true;
      payload: InsightsPayload;
      availableAccounts: AvailableInsightAccount[];
      timeZone: string;
    }
  | {
      ok: false;
      status: 400 | 500;
      error: string;
    };

function extractContentName(joined: unknown): string | null {
  if (!joined) return null;
  if (Array.isArray(joined)) {
    const first = joined[0] as { content_name?: unknown } | undefined;
    return typeof first?.content_name === 'string' ? first.content_name : null;
  }
  if (typeof joined === 'object') {
    const rec = joined as { content_name?: unknown };
    return typeof rec.content_name === 'string' ? rec.content_name : null;
  }
  return null;
}

export async function loadInsightsForUser(params: {
  supabase: Awaited<ReturnType<typeof createServerSupabaseClient>>;
  userId: string;
  query: InsightsQueryInput;
  logPrefix?: string;
}): Promise<LoadInsightsResult> {
  const { supabase, userId, query, logPrefix = '[api/insights]' } = params;

  const preflightWindow = resolveDateWindow({
    range: query.range,
    from: query.from,
    to: query.to,
  });
  if (!preflightWindow.ok) {
    return { ok: false, status: 400, error: preflightWindow.error };
  }

  const [settingsRes, accountsRes] = await Promise.all([
    supabase
      .from('user_settings')
      .select('default_timezone')
      .eq('user_id', userId)
      .maybeSingle(),
    supabase
      .from('social_accounts')
      .select('id, platform, account_name, username, connection_status')
      .eq('user_id', userId)
      .in('platform', ['youtube', 'facebook', 'instagram'])
      .order('platform', { ascending: true })
      .order('account_name', { ascending: true }),
  ]);

  if (accountsRes.error) {
    console.error(`${logPrefix} social_accounts query failed:`, redactSensitive(accountsRes.error));
    return { ok: false, status: 500, error: 'Failed to load connected accounts' };
  }

  const rawTimezone = !settingsRes.error ? settingsRes.data?.default_timezone : null;
  const timeZone =
    typeof rawTimezone === 'string' && rawTimezone.trim() ? rawTimezone.trim() : 'Asia/Karachi';

  const window = resolveDateWindow({
    range: query.range,
    from: query.from,
    to: query.to,
    timeZone,
  });
  if (!window.ok) {
    return { ok: false, status: 400, error: window.error };
  }

  const availableAccounts = (accountsRes.data ?? []) as AvailableInsightAccount[];
  const filteredAccounts = availableAccounts.filter((acct) => {
    if (query.platform !== 'all' && acct.platform !== query.platform) return false;
    if (query.accountId && acct.id !== query.accountId) return false;
    return true;
  });

  let accountSnaps: SnapshotQueryRow[] = [];
  let postSnaps: SnapshotQueryRow[] = [];
  let publishedPosts: Array<{
    id: string;
    social_account_id: string;
    platform: InsightsPlatform;
    title: string | null;
    caption: string | null;
    published_at: string | null;
    published_url: string | null;
    content_name: string | null;
  }> = [];

  if (filteredAccounts.length > 0) {
    const accountIds = filteredAccounts.map((a) => a.id);

    let accountSnapsQuery = supabase
      .from('analytics_snapshots')
      .select('social_account_id, post_platform_id, metric_name, metric_value, collected_at, date_range')
      .eq('user_id', userId)
      .in('social_account_id', accountIds)
      .is('post_platform_id', null)
      .gte('collected_at', window.startIso)
      .lte('collected_at', window.endIso);

    if (query.range !== 'custom') {
      accountSnapsQuery = accountSnapsQuery.in('date_range', ['lifetime', query.range]);
    }

    const [accountSnapsRes, postsRes] = await Promise.all([
      accountSnapsQuery.order('collected_at', { ascending: false }).limit(5000),
      supabase
        .from('post_platforms')
        .select('id, social_account_id, platform, title, caption, published_at, published_url, scheduled_posts(content_name)')
        .eq('user_id', userId)
        .eq('publishing_status', 'published')
        .in('social_account_id', accountIds)
        .order('published_at', { ascending: false, nullsFirst: false })
        .limit(100),
    ]);

    if (accountSnapsRes.error) {
      console.error(
        `${logPrefix} analytics_snapshots query failed:`,
        redactSensitive(accountSnapsRes.error),
      );
      return { ok: false, status: 500, error: 'Failed to load analytics snapshots' };
    }
    if (postsRes.error) {
      console.error(`${logPrefix} post_platforms query failed:`, redactSensitive(postsRes.error));
      return { ok: false, status: 500, error: 'Failed to load published posts' };
    }

    accountSnaps = (accountSnapsRes.data ?? []) as SnapshotQueryRow[];
    publishedPosts = ((postsRes.data ?? []) as PostPlatformJoinedRow[]).map((post) => ({
      id: post.id,
      social_account_id: post.social_account_id,
      platform: post.platform,
      title: post.title,
      caption: post.caption,
      published_at: post.published_at,
      published_url: post.published_url,
      content_name: extractContentName(post.scheduled_posts),
    }));

    const publishedPostIds = publishedPosts.map((p) => p.id);
    if (publishedPostIds.length > 0) {
      const postSnapsRes = await supabase
        .from('analytics_snapshots')
        .select('social_account_id, post_platform_id, metric_name, metric_value, collected_at, date_range')
        .eq('user_id', userId)
        .in('post_platform_id', publishedPostIds)
        .eq('date_range', 'lifetime')
        .order('collected_at', { ascending: false })
        .limit(2000);

      if (postSnapsRes.error) {
        console.error(
          `${logPrefix} post analytics_snapshots query failed:`,
          redactSensitive(postSnapsRes.error),
        );
        return { ok: false, status: 500, error: 'Failed to load analytics snapshots' };
      }
      postSnaps = (postSnapsRes.data ?? []) as SnapshotQueryRow[];
    }
  }

  const payload = aggregateInsights({
    range: query.range,
    windowLabel: window.label,
    startIso: window.startIso,
    endIso: window.endIso,
    timeZone,
    accounts: filteredAccounts,
    snapshots: [...accountSnaps, ...postSnaps],
    publishedPosts,
  });

  return {
    ok: true,
    payload,
    availableAccounts,
    timeZone,
  };
}
