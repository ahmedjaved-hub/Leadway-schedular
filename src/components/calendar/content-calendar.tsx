'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { ChevronLeft, ChevronRight, X } from 'lucide-react';
import {
  formatDateTimeInZone,
  getDateKeyInZone,
  utcIsoToZonedInput,
  zonedLocalToUtcIso,
} from '@/lib/posts/time';
import { INSTAGRAM_MAX_CAPTION_LENGTH, buildInstagramCaption } from '@/lib/posts/schema';
import type { PublishingStatus } from '@/lib/db/types';

export interface CalendarPostItem {
  id: string;
  platform: string;
  title: string | null;
  caption: string | null;
  description: string | null;
  scheduled_at: string | null;
  publishing_status: PublishingStatus;
  published_url: string | null;
  error_message: string | null;
  platform_options?: Record<string, unknown> | null;
  scheduled_posts?: { content_name: string } | null;
  social_accounts?: { account_name: string } | null;
}

type ViewMode = 'month' | 'week' | 'day';

const STATUS_COLORS: Record<PublishingStatus, string> = {
  draft: 'bg-slate-100 text-slate-700 border-slate-200',
  scheduled: 'bg-blue-50 text-blue-800 border-blue-200',
  processing: 'bg-amber-50 text-amber-800 border-amber-200',
  published: 'bg-emerald-50 text-emerald-800 border-emerald-200',
  failed: 'bg-red-50 text-red-800 border-red-200',
  cancelled: 'bg-slate-100 text-slate-400 border-slate-200 line-through',
};

function toDateKey(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function dateInZone(timezone: string): Date {
  const [y, m, d] = getDateKeyInZone(new Date().toISOString(), timezone).split('-').map(Number);
  return new Date(y, m - 1, d);
}

export function ContentCalendar({ timezone }: { timezone: string }) {
  const [view, setView] = useState<ViewMode>('month');
  const [cursor, setCursor] = useState(() => dateInZone(timezone));
  const [items, setItems] = useState<CalendarPostItem[]>([]);
  const [drafts, setDrafts] = useState<CalendarPostItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [modalError, setModalError] = useState<string | null>(null);

  const [selected, setSelected] = useState<CalendarPostItem | null>(null);
  const [editTitle, setEditTitle] = useState('');
  const [editCaption, setEditCaption] = useState('');
  const [editLinkUrl, setEditLinkUrl] = useState('');
  const [editHashtags, setEditHashtags] = useState('');
  const [editLocalTime, setEditLocalTime] = useState('');
  const [saving, setSaving] = useState(false);

  const loadPosts = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const from = new Date(cursor.getFullYear(), cursor.getMonth() - 1, 1).toISOString();
      const to = new Date(cursor.getFullYear(), cursor.getMonth() + 2, 1).toISOString();
      const [rangeRes, draftRes] = await Promise.all([
        fetch(`/api/posts?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`),
        fetch('/api/posts?status=draft'),
      ]);
      const rangeBody = (await rangeRes.json()) as { items?: CalendarPostItem[]; error?: string };
      const draftBody = (await draftRes.json()) as { items?: CalendarPostItem[]; error?: string };
      if (!rangeRes.ok) {
        setError(rangeBody.error ?? 'Failed to load scheduled posts');
        return;
      }
      setItems(rangeBody.items ?? []);
      setDrafts(draftBody.items ?? []);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load calendar');
    } finally {
      setLoading(false);
    }
  }, [cursor]);

  useEffect(() => {
    void loadPosts();
  }, [loadPosts]);

  const byDateKey = useMemo(() => {
    const map = new Map<string, CalendarPostItem[]>();
    for (const item of items) {
      if (!item.scheduled_at) continue;
      const key = getDateKeyInZone(item.scheduled_at, timezone);
      const list = map.get(key) ?? [];
      list.push(item);
      map.set(key, list);
    }
    return map;
  }, [items, timezone]);

  const days = useMemo(() => {
    const list: Date[] = [];
    if (view === 'month') {
      const first = new Date(cursor.getFullYear(), cursor.getMonth(), 1);
      const start = new Date(first);
      start.setDate(first.getDate() - first.getDay());
      for (let i = 0; i < 42; i++) {
        const d = new Date(start);
        d.setDate(start.getDate() + i);
        list.push(d);
      }
    } else if (view === 'week') {
      const start = new Date(cursor);
      start.setDate(cursor.getDate() - cursor.getDay());
      for (let i = 0; i < 7; i++) {
        const d = new Date(start);
        d.setDate(start.getDate() + i);
        list.push(d);
      }
    } else {
      list.push(new Date(cursor));
    }
    return list;
  }, [cursor, view]);

  function stepCursor(dir: -1 | 1) {
    setCursor((prev) => {
      const next = new Date(prev);
      if (view === 'month') next.setMonth(prev.getMonth() + dir);
      else if (view === 'week') next.setDate(prev.getDate() + dir * 7);
      else next.setDate(prev.getDate() + dir);
      return next;
    });
  }

  function openItem(item: CalendarPostItem) {
    setSelected(item);
    setModalError(null);
    setEditTitle(item.title ?? '');
    setEditCaption(item.caption ?? '');
    const opts = item.platform_options ?? {};
    setEditLinkUrl(typeof opts.link_url === 'string' ? opts.link_url : '');
    setEditHashtags(typeof opts.hashtags === 'string' ? opts.hashtags : '');
    setEditLocalTime(utcIsoToZonedInput(item.scheduled_at, timezone));
  }

  async function mutateSelected(payload: Record<string, unknown>) {
    if (!selected) return;
    setSaving(true);
    setModalError(null);
    try {
      const res = await fetch(`/api/posts/${encodeURIComponent(selected.id)}`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const body = (await res.json()) as { error?: string };
      if (!res.ok) {
        setModalError(body.error ?? 'Action failed');
        return;
      }
      setSelected(null);
      await loadPosts();
    } catch (err) {
      setModalError(err instanceof Error ? err.message : 'Action failed');
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => stepCursor(-1)}
            className="rounded-lg border border-slate-200 p-1.5 hover:bg-slate-50"
            aria-label="Previous period"
          >
            <ChevronLeft className="h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={() => setCursor(dateInZone(timezone))}
            className="rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium hover:bg-slate-50"
          >
            Today
          </button>
          <button
            type="button"
            onClick={() => stepCursor(1)}
            className="rounded-lg border border-slate-200 p-1.5 hover:bg-slate-50"
            aria-label="Next period"
          >
            <ChevronRight className="h-4 w-4" />
          </button>
          <span className="ml-2 text-sm font-semibold text-slate-900">
            {cursor.toLocaleDateString('en-US', { month: 'long', year: 'numeric' })}
          </span>
        </div>

        <div className="flex items-center gap-1 rounded-lg bg-slate-100 p-1 text-xs">
          {(['month', 'week', 'day'] as const).map((m) => (
            <button
              key={m}
              type="button"
              onClick={() => setView(m)}
              className={`rounded-md px-3 py-1 font-medium capitalize ${
                view === m ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'
              }`}
            >
              {m}
            </button>
          ))}
        </div>
      </div>

      {error && (
        <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-xs text-red-700">
          {error}
        </div>
      )}

      {loading ? (
        <div className="rounded-2xl border border-slate-200 bg-white p-6 text-sm text-slate-500">
          Loading calendar...
        </div>
      ) : (
        <div
          className={`grid gap-px overflow-hidden rounded-2xl border border-slate-200 bg-slate-200 ${
            view === 'day' ? 'grid-cols-1' : 'grid-cols-7'
          }`}
        >
          {view !== 'day' &&
            ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map((d) => (
              <div
                key={d}
                className="bg-slate-50 px-3 py-2 text-center text-xs font-semibold text-slate-600"
              >
                {d}
              </div>
            ))}

          {days.map((day) => {
            const key = toDateKey(day);
            const dayItems = byDateKey.get(key) ?? [];
            const inCurrentMonth = day.getMonth() === cursor.getMonth();
            return (
              <div
                key={key}
                className={`min-h-[110px] bg-white p-2 ${
                  view === 'month' && !inCurrentMonth ? 'bg-slate-50/70 text-slate-400' : ''
                }`}
              >
                <p className="text-xs font-semibold">
                  {view === 'day'
                    ? day.toLocaleDateString('en-US', {
                        weekday: 'long',
                        month: 'long',
                        day: 'numeric',
                      })
                    : day.getDate()}
                </p>
                <div className="mt-1.5 space-y-1">
                  {dayItems.map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => openItem(item)}
                      className={`block w-full truncate rounded border px-1.5 py-1 text-left text-[11px] font-medium ${STATUS_COLORS[item.publishing_status]}`}
                    >
                      [{item.platform.slice(0, 2).toUpperCase()}]{' '}
                      {item.title || item.scheduled_posts?.content_name || 'Untitled'}
                    </button>
                  ))}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {drafts.length > 0 && (
        <section className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
          <h2 className="text-xs font-semibold uppercase tracking-wide text-slate-500">
            Unscheduled Drafts ({drafts.length})
          </h2>
          <div className="mt-2 flex flex-wrap gap-2">
            {drafts.map((d) => (
              <button
                key={d.id}
                type="button"
                onClick={() => openItem(d)}
                className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100"
              >
                {d.platform.toUpperCase()} · {d.title || d.scheduled_posts?.content_name || 'Draft'}
              </button>
            ))}
          </div>
        </section>
      )}

      {/* Edit / Reschedule Modal */}
      {selected && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
          <div className="w-full max-w-md space-y-4 rounded-2xl bg-white p-6 shadow-xl">
            <div className="flex items-center justify-between">
              <div>
                <h3 className="text-base font-semibold text-slate-900">
                  {selected.platform.toUpperCase()} · {selected.social_accounts?.account_name}
                </h3>
                <p className="text-xs text-slate-500">
                  Status: <strong>{selected.publishing_status}</strong> ·{' '}
                  {formatDateTimeInZone(selected.scheduled_at, timezone)}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setSelected(null)}
                className="rounded-lg p-1 text-slate-500 hover:bg-slate-100"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            {selected.published_url && (
              <a
                href={selected.published_url}
                target="_blank"
                rel="noreferrer"
                className="block rounded-lg bg-emerald-50 px-3 py-2 text-xs font-medium text-emerald-800 underline"
              >
                Published: {selected.published_url}
              </a>
            )}

            {selected.error_message && (
              <p className="rounded-lg bg-red-50 px-3 py-2 text-xs text-red-700">
                {selected.error_message}
              </p>
            )}

            {modalError && (
              <p className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">
                {modalError}
              </p>
            )}

            {selected.publishing_status === 'cancelled' && (
              <div className="flex flex-wrap gap-2 pt-2">
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => void mutateSelected({ action: 'retry' })}
                  className="rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-60"
                >
                  Re-queue &amp; Publish Now
                </button>
              </div>
            )}

            {selected.publishing_status !== 'published' &&
              selected.publishing_status !== 'processing' &&
              selected.publishing_status !== 'cancelled' && (
                <div className="space-y-3">
                  {selected.platform === 'youtube' ? (
                    <div>
                      <label className="mb-1 block text-xs font-medium text-slate-700">Title</label>
                      <input
                        type="text"
                        maxLength={100}
                        value={editTitle}
                        onChange={(e) => setEditTitle(e.target.value)}
                        className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                      />
                    </div>
                  ) : (
                    <>
                      <div>
                        <label className="mb-1 flex justify-between text-xs font-medium text-slate-700">
                          <span>Caption</span>
                          {selected.platform === 'instagram' && (
                            <span
                              className={
                                buildInstagramCaption(editCaption, editHashtags).length >
                                INSTAGRAM_MAX_CAPTION_LENGTH
                                  ? 'font-semibold text-red-600'
                                  : 'text-slate-400'
                              }
                            >
                              {buildInstagramCaption(editCaption, editHashtags).length}/
                              {INSTAGRAM_MAX_CAPTION_LENGTH}
                            </span>
                          )}
                        </label>
                        <textarea
                          rows={3}
                          value={editCaption}
                          onChange={(e) => setEditCaption(e.target.value)}
                          className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                        />
                      </div>

                      {selected.platform === 'facebook' && (
                        <div>
                          <label className="mb-1 block text-xs font-medium text-slate-700">
                            Link Attachment URL (optional)
                          </label>
                          <input
                            type="url"
                            value={editLinkUrl}
                            onChange={(e) => setEditLinkUrl(e.target.value)}
                            placeholder="https://..."
                            className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                          />
                        </div>
                      )}

                      {selected.platform === 'instagram' && (
                        <div>
                          <label className="mb-1 block text-xs font-medium text-slate-700">
                            Hashtags (optional)
                          </label>
                          <input
                            type="text"
                            value={editHashtags}
                            onChange={(e) => setEditHashtags(e.target.value)}
                            placeholder="#brand #launch"
                            className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                          />
                        </div>
                      )}
                    </>
                  )}
                  <div>
                    <label className="mb-1 block text-xs font-medium text-slate-700">
                      Reschedule ({timezone})
                    </label>
                    <input
                      type="datetime-local"
                      value={editLocalTime}
                      onChange={(e) => setEditLocalTime(e.target.value)}
                      className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                    />
                  </div>
                  <div className="flex flex-wrap gap-2 pt-2">
                    <button
                      type="button"
                      disabled={saving}
                      onClick={() => {
                        const scheduled_at = editLocalTime
                          ? zonedLocalToUtcIso(editLocalTime, timezone)
                          : null;
                        let platform_options: Record<string, unknown> | undefined;
                        if (selected.platform === 'facebook') {
                          const nextOpts: Record<string, unknown> = {
                            ...(selected.platform_options ?? {}),
                          };
                          if (editLinkUrl.trim()) {
                            nextOpts.link_url = editLinkUrl.trim();
                          } else {
                            delete nextOpts.link_url;
                          }
                          platform_options = nextOpts;
                        } else if (selected.platform === 'instagram') {
                          const nextOpts: Record<string, unknown> = {
                            ...(selected.platform_options ?? {}),
                          };
                          if (editHashtags.trim()) {
                            nextOpts.hashtags = editHashtags.trim();
                          } else {
                            delete nextOpts.hashtags;
                          }
                          platform_options = nextOpts;
                        }
                        void mutateSelected({
                          action: 'edit',
                          title: selected.platform === 'youtube' ? editTitle : undefined,
                          caption: selected.platform !== 'youtube' ? editCaption : undefined,
                          platform_options,
                          scheduled_at,
                          publishing_status: scheduled_at ? 'scheduled' : 'draft',
                        });
                      }}
                      className="rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-60"
                    >
                      Save Changes
                    </button>
                    <button
                      type="button"
                      disabled={saving}
                      onClick={() => void mutateSelected({ action: 'publish_now' })}
                      className="rounded-lg border border-blue-200 bg-blue-50 px-3 py-1.5 text-xs font-medium text-blue-800 hover:bg-blue-100 disabled:opacity-60"
                    >
                      Publish Now
                    </button>
                    <button
                      type="button"
                      disabled={saving}
                      onClick={() => void mutateSelected({ action: 'cancel' })}
                      className="rounded-lg border border-red-200 bg-white px-3 py-1.5 text-xs font-medium text-red-700 hover:bg-red-50 disabled:opacity-60"
                    >
                      Cancel Post
                    </button>
                  </div>
                </div>
              )}
          </div>
        </div>
      )}
    </div>
  );
}
