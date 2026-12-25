import Link from 'next/link';
import { createServerSupabaseClient } from '@/lib/supabase/server';
import type { PublishingLogRow, SocialAccountRow } from '@/lib/db/types';

export default async function DashboardHomePage() {
  const supabase = await createServerSupabaseClient();

  const [scheduledRes, publishedRes, failedRes, accountsRes, logsRes] = await Promise.all([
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
    supabase.from('social_accounts').select('id, platform, account_name, connection_status'),
    supabase
      .from('publishing_logs')
      .select('id, workflow_name, action, status, error_message, created_at')
      .order('created_at', { ascending: false })
      .limit(5),
  ]);

  const accounts = (accountsRes.data ?? []) as Pick<
    SocialAccountRow,
    'id' | 'platform' | 'account_name' | 'connection_status'
  >[];
  const connectedCount = accounts.filter((a) => a.connection_status === 'connected').length;
  const expiredAccounts = accounts.filter((a) =>
    ['expired', 'revoked', 'error'].includes(a.connection_status),
  );
  const recentLogs = (logsRes.data ?? []) as Pick<
    PublishingLogRow,
    'id' | 'workflow_name' | 'action' | 'status' | 'error_message' | 'created_at'
  >[];

  const stats = [
    { label: 'Scheduled Posts', value: scheduledRes.count ?? 0, href: '/calendar' },
    { label: 'Published Posts', value: publishedRes.count ?? 0, href: '/history' },
    { label: 'Failed Jobs', value: failedRes.count ?? 0, href: '/logs' },
    { label: 'Connected Accounts', value: connectedCount, href: '/accounts' },
  ];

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
                      {log.workflow_name ?? 'system'} · {new Date(log.created_at).toLocaleString()}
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
          <p className="mt-4 text-sm text-slate-500">
            Account and Leadway-published post metrics will populate automatically once platform
            connections (Phases 3–4) and the Analytics Collector (Phase 6) are active.
          </p>
        </section>
      </div>
    </div>
  );
}
