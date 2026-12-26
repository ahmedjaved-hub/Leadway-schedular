'use client';

import { useCallback, useEffect, useState } from 'react';
import { ExternalLink, RefreshCw, RotateCcw, Trash2 } from 'lucide-react';
import { formatDateTimeInZone } from '@/lib/posts/time';
import type { PublishingStatus } from '@/lib/db/types';

interface HistoryItem {
  id: string;
  platform: string;
  title: string | null;
  caption: string | null;
  scheduled_at: string | null;
  published_at: string | null;
  publishing_status: PublishingStatus;
  published_url: string | null;
  error_message: string | null;
  attempt_count: number;
  max_attempts: number;
  scheduled_posts?: { content_name: string } | null;
  social_accounts?: { account_name: string } | null;
}

const BADGE_CLASS: Record<PublishingStatus, string> = {
  draft: 'bg-slate-100 text-slate-700',
  scheduled: 'bg-blue-50 text-blue-700',
  processing: 'bg-amber-50 text-amber-800',
  published: 'bg-emerald-50 text-emerald-700',
  failed: 'bg-red-50 text-red-700',
  cancelled: 'bg-slate-100 text-slate-500',
};

export function PublishingHistory({ timezone }: { timezone: string }) {
  const [items, setItems] = useState<HistoryItem[]>([]);
  const [statusFilter, setStatusFilter] = useState('all');
  const [platformFilter, setPlatformFilter] = useState('all');
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams();
      if (statusFilter !== 'all') params.set('status', statusFilter);
      if (platformFilter !== 'all') params.set('platform', platformFilter);
      const res = await fetch(`/api/posts?${params.toString()}`);
      const body = (await res.json()) as { items?: HistoryItem[]; error?: string };
      if (!res.ok) {
        setError(body.error ?? 'Failed to load publishing history');
        return;
      }
      setItems(body.items ?? []);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load history');
    } finally {
      setLoading(false);
    }
  }, [platformFilter, statusFilter]);

  useEffect(() => {
    void load();
  }, [load]);

  async function handleRetry(id: string) {
    setBusyId(id);
    setError(null);
    try {
      const res = await fetch(`/api/posts/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ action: 'retry' }),
      });
      if (!res.ok) {
        const body = (await res.json()) as { error?: string };
        setError(body.error ?? 'Retry failed');
        return;
      }
      await load();
    } finally {
      setBusyId(null);
    }
  }

  async function handleDelete(id: string) {
    setBusyId(id);
    setError(null);
    try {
      const res = await fetch(`/api/posts/${encodeURIComponent(id)}`, { method: 'DELETE' });
      if (!res.ok) {
        const body = (await res.json()) as { error?: string };
        setError(body.error ?? 'Delete failed');
        return;
      }
      await load();
    } finally {
      setBusyId(null);
    }
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
        <div className="flex flex-wrap items-center gap-2">
          <select
            value={platformFilter}
            onChange={(e) => setPlatformFilter(e.target.value)}
            className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs text-slate-900"
          >
            <option value="all">All Platforms</option>
            <option value="youtube">YouTube</option>
            <option value="facebook">Facebook</option>
            <option value="instagram">Instagram</option>
          </select>
          <select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
            className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs text-slate-900"
          >
            <option value="all">All Statuses</option>
            <option value="published">Published</option>
            <option value="scheduled">Scheduled</option>
            <option value="processing">Processing</option>
            <option value="failed">Failed</option>
            <option value="draft">Draft</option>
            <option value="cancelled">Cancelled</option>
          </select>
        </div>

        <button
          type="button"
          onClick={() => void load()}
          className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
        >
          <RefreshCw className="h-3.5 w-3.5" />
          Refresh
        </button>
      </div>

      {error && (
        <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-xs text-red-700">
          {error}
        </div>
      )}

      <div className="overflow-x-auto rounded-2xl border border-slate-200 bg-white shadow-sm">
        {loading ? (
          <p className="p-6 text-sm text-slate-500">Loading publishing history...</p>
        ) : items.length === 0 ? (
          <p className="p-6 text-sm text-slate-500">No posts match the current filters.</p>
        ) : (
          <table className="w-full text-left text-xs">
            <thead className="border-b border-slate-200 bg-slate-50 text-slate-600">
              <tr>
                <th className="px-4 py-3 font-semibold">Content</th>
                <th className="px-4 py-3 font-semibold">Platform / Account</th>
                <th className="px-4 py-3 font-semibold">Status</th>
                <th className="px-4 py-3 font-semibold">Time ({timezone})</th>
                <th className="px-4 py-3 font-semibold">Result</th>
                <th className="px-4 py-3 font-semibold text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {items.map((item) => (
                <tr key={item.id} className="hover:bg-slate-50">
                  <td className="px-4 py-3">
                    <p className="font-medium text-slate-900">
                      {item.title || item.caption || item.scheduled_posts?.content_name || 'Untitled'}
                    </p>
                    <p className="text-[11px] text-slate-500">
                      Attempts: {item.attempt_count}/{item.max_attempts}
                    </p>
                  </td>
                  <td className="px-4 py-3">
                    <span className="font-semibold uppercase text-slate-800">{item.platform}</span>
                    <p className="text-[11px] text-slate-500">
                      {item.social_accounts?.account_name ?? '—'}
                    </p>
                  </td>
                  <td className="px-4 py-3">
                    <span
                      className={`inline-block rounded-full px-2.5 py-0.5 font-medium ${BADGE_CLASS[item.publishing_status]}`}
                    >
                      {item.publishing_status}
                    </span>
                  </td>
                  <td className="px-4 py-3 text-slate-600">
                    {formatDateTimeInZone(item.published_at ?? item.scheduled_at, timezone)}
                  </td>
                  <td className="max-w-xs px-4 py-3">
                    {item.published_url ? (
                      <a
                        href={item.published_url}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center gap-1 font-medium text-emerald-700 underline"
                      >
                        View Post
                        <ExternalLink className="h-3 w-3" />
                      </a>
                    ) : item.error_message ? (
                      <p className="truncate text-red-600" title={item.error_message}>
                        {item.error_message}
                      </p>
                    ) : (
                      <span className="text-slate-400">—</span>
                    )}
                  </td>
                  <td className="px-4 py-3 text-right">
                    <div className="inline-flex items-center gap-1.5">
                      {(item.publishing_status === 'failed' ||
                        item.publishing_status === 'cancelled') && (
                        <button
                          type="button"
                          disabled={busyId === item.id}
                          onClick={() => void handleRetry(item.id)}
                          className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1 font-medium text-slate-700 hover:bg-slate-100 disabled:opacity-60"
                        >
                          <RotateCcw className="h-3 w-3" />
                          Retry
                        </button>
                      )}
                      {(item.publishing_status === 'draft' ||
                        item.publishing_status === 'cancelled') && (
                        <button
                          type="button"
                          disabled={busyId === item.id}
                          onClick={() => void handleDelete(item.id)}
                          className="rounded-lg border border-red-200 bg-white p-1 text-red-600 hover:bg-red-50 disabled:opacity-60"
                          aria-label="Delete item"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      )}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}
