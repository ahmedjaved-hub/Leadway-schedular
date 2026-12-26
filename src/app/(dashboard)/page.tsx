import Link from 'next/link';
import { createServerSupabaseClient } from '@/lib/supabase/server';
import { formatDateTimeInZone } from '@/lib/posts/time';
import { aggregateInsights, type InsightsPlatform } from '@/lib/insights/schema';
import type { AnalyticsSnapshotRow, PublishingLogRow, SocialAccountRow } from '@/lib/db/types';

function formatOverviewMetric(value: number | null, signed = false): string {
  if (value === null || !Number.isFinite(value)) return 'Unavailable';
  const sign = signed && value > 0 ? '+' : '';
  return `${sign}${new Intl.NumberFormat('en-US', { maximumFractionDigits: 1 }).format(value)}`;
}

export default async function DashboardHomePage() {
  const supabase = await createServerSupabaseClient();

  const [scheduledRes, publishedRes, failedRes, accountsRes, logsRes, snapshotsRes, settingsRes] =
    await Promise.all([
      supabase
        .from('post_platforms')
        .select('id', { count: 'exact', head: true })
        .eq('publishing_status', 'scheduled'),
      supabase
        .from('post_platforms')
        .select('id', { count: 'exact', head: true })
        .eq('publishing_status', 'published'),
      supabase
        .from('post_platforms')
        .select('id', { count: 'exact', head: true })
        .eq('publishing_status', 'failed'),
      supabase
        .from('social_accounts')
        .select('id, platform, account_name, username, connection_status'),
      supabase
        .from('publishing_logs')
        .select('id, workflow_name, action, status, error_message, created_at')
        .order('created_at', { ascending: false })
        .limit(5),
      supabase
        .from('analytics_snapshots')
        .select('social_account_id, post_platform_id, metric_name, metric_value, collected_at, date_range')
        .is('post_platform_id', null)
        .order('collected_at', { ascending: false })
        .limit(500),
      supabase.from('user_settings').select('default_timezone').maybeSingle(),
    ]);

  const accounts = (accountsRes.data ?? []) as Pick<
    SocialAccountRow,
    'id' | 'platform' | 'account_name' | 'username' | 'connection_status'
  >[];
  const connectedCount = accounts.filter((a) => a.connection_status === 'connected').length;
  const expiredAccounts = accounts.filter((a) =>
    ['expired', 'revoked', 'error'].includes(a.connection_status),
  );
  const recentLogs = (logsRes.data ?? []) as Pick<
    PublishingLogRow,
    'id' | 'workflow_name' | 'action' | 'status' | 'error_message' | 'created_at'
  >[];

  const timezone = settingsRes.data?.default_timezone || 'Asia/Karachi';
  const snapshots = (snapshotsRes.data ?? []) as Pick<
    AnalyticsSnapshotRow,
    'social_account_id' | 'post_platform_id' | 'metric_name' | 'metric_value' | 'collected_at' | 'date_range'
  >[];

  const insightsAccounts = accounts.filter(
    (a): a is typeof a & { platform: InsightsPlatform } =>
      a.platform === 'youtube' || a.platform === 'facebook' || a.platform === 'instagram',
  );

  const nowIso = new Date().toISOString();
  const snapshotSummary =
    snapshots.length > 0
      ? aggregateInsights({
          range: '30d',
          windowLabel: 'Latest snapshot',
          startIso: nowIso,
          endIso: nowIso,
          accounts: insightsAccounts,
          snapshots,
          publishedPosts: [],
        })
      : null;

  const stats = [
    { label: 'Scheduled Posts', value: scheduledRes.count ?? 0, href: '/calendar' },
    { label: 'Published Posts', value: publishedRes.count ?? 0, href: '/history' },
    { label: 'Failed Jobs', value: failedRes.count ?? 0, href: '/logs' },
    { label: 'Connected Accounts', value: connectedCount, href: '/accounts' },
  ];

  const overviewMetrics = snapshotSummary
    ? [
        { label: 'Followers', value: snapshotSummary.kpis.followers, signed: false },
        { label: 'Views', value: snapshotSummary.kpis.views, signed: false },
        { label: 'Engagement', value: snapshotSummary.kpis.engagement, signed: false },
        { label: 'Audience Growth', value: snapshotSummary.kpis.audienceGrowth, signed: true },
      ]
    : [];

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-slate-900">Dashboard</h1>
        <p className="mt-1 text-sm text-slate-600">
          Central overview of your YouTube, Facebook Pages, and Instagram automation pipeline.
        </p>
      </div>

      {expiredAccounts.length > 0 && (
        <div className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">
          <strong>Action needed:</strong> {expiredAccounts.length} connected account(s) require
          reconnection.{' '}
          <Link href="/accounts" className="font-medium underline">
            Review Connected Accounts
          </Link>
        </div>
      )}

      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {stats.map((stat) => (
          <Link
            key={stat.label}
            href={stat.href}
            className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm transition hover:border-slate-300"
          >
            <p className="text-xs font-medium uppercase tracking-wide text-slate-500">
              {stat.label}
            </p>
            <p className="mt-2 text-3xl font-bold text-slate-900">{stat.value}</p>
          </Link>
        ))}
      </div>

      <div className="grid gap-6 lg:grid-cols-2">
        <section className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
          <div className="flex items-center justify-between">
            <h2 className="text-base font-semibold text-slate-900">Recent Activity</h2>
            <Link href="/logs" className="text-xs font-medium text-slate-600 hover:text-slate-900">
              View all logs
            </Link>
          </div>
          {recentLogs.length === 0 ? (
            <p className="mt-4 text-sm text-slate-500">
              No publishing or automation events recorded yet.
            </p>
          ) : (
            <ul className="mt-4 divide-y divide-slate-100 text-sm">
              {recentLogs.map((log) => (
                <li key={log.id} className="flex items-center justify-between py-2.5">
                  <div>
                    <p className="font-medium text-slate-800">{log.action}</p>
                    <p className="text-xs text-slate-500">
                      {log.workflow_name ?? 'system'} · {formatDateTimeInZone(log.created_at, timezone)}
                    </p>
                  </div>
                  <span className="rounded-full bg-slate-100 px-2.5 py-0.5 text-xs font-medium text-slate-700">
                    {log.status}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </section>

        <section className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
          <div className="flex items-center justify-between">
            <h2 className="text-base font-semibold text-slate-900">Performance Overview</h2>
            <Link
              href="/insights"
              className="text-xs font-medium text-slate-600 hover:text-slate-900"
            >
              Open Insights
            </Link>
          </div>

          {!snapshotSummary || !snapshotSummary.lastCollectedAt ? (
            <div className="mt-4 rounded-xl border border-dashed border-slate-200 bg-slate-50/70 p-4 text-sm text-slate-600">
              <p>Click Collect Now on Insights to pull your first snapshot.</p>
              <Link
                href="/insights"
                className="mt-3 inline-flex items-center rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-slate-800"
              >
                Go to Insights
              </Link>
            </div>
          ) : (
            <div className="mt-4 space-y-3">
              <div className="grid grid-cols-2 gap-3">
                {overviewMetrics.map((metric) => {
                  const isNull = metric.value === null;
                  return (
                    <div
                      key={metric.label}
                      className="rounded-xl border border-slate-100 bg-slate-50/70 p-3.5"
                    >
                      <p className="text-[11px] font-medium uppercase tracking-wide text-slate-500">
                        {metric.label}
                      </p>
                      <p
                        className={`mt-1 ${
                          isNull
                            ? 'text-sm font-medium italic text-slate-400'
                            : 'text-xl font-bold text-slate-900'
                        }`}
                      >
                        {formatOverviewMetric(metric.value, metric.signed)}
                      </p>
                    </div>
                  );
                })}
              </div>
              <p className="text-xs text-slate-500">
                Last collected:{' '}
                <span className="font-medium text-slate-700">
                  {formatDateTimeInZone(snapshotSummary.lastCollectedAt, timezone)}
                </span>
              </p>
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
