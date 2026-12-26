import { NextResponse } from 'next/server';
import { requireOwnerSession } from '@/lib/auth/owner-guard';
import { createServerSupabaseClient } from '@/lib/supabase/server';
import { redactSensitive } from '@/lib/security/redaction';
import {
  aggregateInsights,
  buildInsightsCsv,
  insightsQuerySchema,
  resolveDateWindow,
  type InsightsPlatform,
} from '@/lib/insights/schema';

interface SocialAccountLite {
  id: string;
  platform: InsightsPlatform;
  account_name: string;
  username: string | null;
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

export async function GET(request: Request) {
  try {
    const session = await requireOwnerSession();
    if (!session.ok) {
      return NextResponse.json({ error: session.error }, { status: session.status });
    }

    const url = new URL(request.url);
    const parsed = insightsQuerySchema.safeParse({
      range: url.searchParams.get('range') || undefined,
      from: url.searchParams.get('from') || undefined,
      to: url.searchParams.get('to') || undefined,
      platform: url.searchParams.get('platform') || undefined,
      accountId: url.searchParams.get('accountId') || undefined,
    });

    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message || 'Invalid query parameters' },
        { status: 400 },
      );
    }

    const window = resolveDateWindow({
      range: parsed.data.range,
      from: parsed.data.from,
      to: parsed.data.to,
    });
    if (!window.ok) {
      return NextResponse.json({ error: window.error }, { status: 400 });
    }

    const { platform, accountId, range } = parsed.data;
    const supabase = await createServerSupabaseClient();

    const accountsRes = await supabase
      .from('social_accounts')
      .select('id, platform, account_name, username')
      .eq('user_id', session.user.id)
      .in('platform', ['youtube', 'facebook', 'instagram'])
      .order('platform', { ascending: true })
      .order('account_name', { ascending: true });

    if (accountsRes.error) {
      console.error('[api/insights/export] social_accounts query failed:', redactSensitive(accountsRes.error));
      return NextResponse.json({ error: 'Failed to load connected accounts' }, { status: 500 });
    }

    const filteredAccounts = ((accountsRes.data ?? []) as SocialAccountLite[]).filter((acct) => {
      if (platform !== 'all' && acct.platform !== platform) return false;
      if (accountId && acct.id !== accountId) return false;
      return true;
    });

    let snapshots: SnapshotQueryRow[] = [];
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

      const [snapshotsRes, postsRes] = await Promise.all([
        supabase
          .from('analytics_snapshots')
          .select('social_account_id, post_platform_id, metric_name, metric_value, collected_at, date_range')
          .eq('user_id', session.user.id)
          .in('social_account_id', accountIds)
          .gte('collected_at', window.startIso)
          .lte('collected_at', window.endIso)
          .order('collected_at', { ascending: false })
          .limit(5000),
        supabase
          .from('post_platforms')
          .select('id, social_account_id, platform, title, caption, published_at, published_url, scheduled_posts(content_name)')
          .eq('user_id', session.user.id)
          .eq('publishing_status', 'published')
          .in('social_account_id', accountIds)
          .order('published_at', { ascending: false, nullsFirst: false })
          .limit(100),
      ]);

      if (snapshotsRes.error) {
        console.error('[api/insights/export] analytics_snapshots query failed:', redactSensitive(snapshotsRes.error));
        return NextResponse.json({ error: 'Failed to load analytics snapshots' }, { status: 500 });
      }
      if (postsRes.error) {
        console.error('[api/insights/export] post_platforms query failed:', redactSensitive(postsRes.error));
        return NextResponse.json({ error: 'Failed to load published posts' }, { status: 500 });
      }

      snapshots = (snapshotsRes.data ?? []) as SnapshotQueryRow[];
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
    }

    const payload = aggregateInsights({
      range,
      windowLabel: window.label,
      startIso: window.startIso,
      endIso: window.endIso,
      accounts: filteredAccounts,
      snapshots,
      publishedPosts,
    });

    const csv = buildInsightsCsv(payload);

    return new Response(csv, {
      status: 200,
      headers: {
        'content-type': 'text/csv; charset=utf-8',
        'content-disposition': `attachment; filename="leadway-insights-${range}.csv"`,
        'cache-control': 'no-store',
        'x-content-type-options': 'nosniff',
      },
    });
  } catch (err) {
    console.error('[api/insights/export] GET error:', redactSensitive(err));
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}
