'use client';

import { useCallback, useEffect, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { formatDateTimeInZone } from '@/lib/posts/time';
import type { PublishingLogRow, WebhookEventRow } from '@/lib/db/types';

export function AutomationLogs({ timezone }: { timezone: string }) {
  const [tab, setTab] = useState<'publishing' | 'webhooks'>('publishing');
  const [statusFilter, setStatusFilter] = useState('all');
  const [publishingLogs, setPublishingLogs] = useState<PublishingLogRow[]>([]);
  const [webhookEvents, setWebhookEvents] = useState<WebhookEventRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams();
      if (statusFilter !== 'all') params.set('status', statusFilter);
      const res = await fetch(`/api/logs?${params.toString()}`);
      const body = (await res.json()) as {
        publishingLogs?: PublishingLogRow[];
        webhookEvents?: WebhookEventRow[];
        error?: string;
      };
      if (!res.ok) {
        setError(body.error ?? 'Failed to load automation logs');
        return;
      }
      setPublishingLogs(body.publishingLogs ?? []);
      setWebhookEvents(body.webhookEvents ?? []);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load logs');
    } finally {
      setLoading(false);
    }
  }, [statusFilter]);

  useEffect(() => {
    void load();
  }, [load]);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
        <div className="flex items-center gap-2">
          <div className="flex rounded-lg bg-slate-100 p-1 text-xs">
            <button
              type="button"
              onClick={() => setTab('publishing')}
              className={`rounded-md px-3 py-1 font-medium ${
                tab === 'publishing' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'
              }`}
            >
              Publishing &amp; Workflow Logs ({publishingLogs.length})
            </button>
            <button
              type="button"
              onClick={() => setTab('webhooks')}
              className={`rounded-md px-3 py-1 font-medium ${
                tab === 'webhooks' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'
              }`}
            >
              Webhook Events ({webhookEvents.length})
            </button>
          </div>

          {tab === 'publishing' && (
            <select
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
              className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs text-slate-900"
            >
              <option value="all">All Statuses</option>
              <option value="ok">OK</option>
              <option value="error">Error</option>
              <option value="retry_scheduled">Retry Scheduled</option>
              <option value="info">Info</option>
            </select>
          )}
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

      <div className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm">
        {loading ? (
          <p className="p-6 text-sm text-slate-500">Loading logs...</p>
        ) : tab === 'publishing' ? (
          publishingLogs.length === 0 ? (
            <p className="p-6 text-sm text-slate-500">No automation logs recorded yet.</p>
          ) : (
            <ul className="divide-y divide-slate-100 text-xs">
              {publishingLogs.map((log) => (
                <li key={log.id} className="space-y-1.5 px-5 py-3.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <span className="rounded bg-slate-100 px-2 py-0.5 font-mono text-[11px] text-slate-700">
                        {log.workflow_name ?? 'system'}
                      </span>
                      <span className="font-semibold text-slate-900">{log.action}</span>
                      <span
                        className={`rounded-full px-2 py-0.5 text-[11px] font-medium ${
                          log.status === 'error'
                            ? 'bg-red-50 text-red-700'
                            : log.status === 'retry_scheduled'
                              ? 'bg-amber-50 text-amber-800'
                              : 'bg-emerald-50 text-emerald-700'
                        }`}
                      >
                        {log.status}
                      </span>
                    </div>
                    <span className="text-slate-500">
                      {formatDateTimeInZone(log.created_at, timezone)}
                    </span>
                  </div>
                  {log.error_message && <p className="text-red-600">{log.error_message}</p>}
                  {log.response && (
                    <details className="text-[11px] text-slate-500">
                      <summary className="cursor-pointer hover:text-slate-800">
                        Response details (redacted)
                      </summary>
                      <pre className="mt-1 overflow-x-auto rounded-lg bg-slate-50 p-2 font-mono text-[11px] text-slate-700">
                        {JSON.stringify(log.response, null, 2)}
                      </pre>
                    </details>
                  )}
                </li>
              ))}
            </ul>
          )
        ) : webhookEvents.length === 0 ? (
          <p className="p-6 text-sm text-slate-500">No webhook events received yet.</p>
        ) : (
          <ul className="divide-y divide-slate-100 text-xs">
            {webhookEvents.map((ev) => (
              <li key={ev.id} className="space-y-1 px-5 py-3.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <span className="font-semibold uppercase text-slate-800">{ev.platform}</span>
                    <span className="text-slate-700">{ev.event_type}</span>
                    <span className="rounded-full bg-slate-100 px-2 py-0.5 text-[11px] text-slate-700">
                      {ev.processing_status}
                    </span>
                  </div>
                  <span className="text-slate-500">
                    {formatDateTimeInZone(ev.received_at, timezone)}
                  </span>
                </div>
                {ev.error_message && <p className="text-red-600">{ev.error_message}</p>}
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
