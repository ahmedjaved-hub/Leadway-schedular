'use client';

import { useState, type FormEvent } from 'react';
import Link from 'next/link';
import { CalendarClock, CheckCircle2, Film, FolderOpen, Send, X } from 'lucide-react';
import { MediaLibrary, type MediaFileItem } from '@/components/media/media-library';
import type { GooglePickerConfig } from '@/components/media/google-picker-button';
import { YOUTUBE_CATEGORIES } from '@/lib/google/youtube';
import { zonedLocalToUtcIso } from '@/lib/posts/time';

export interface ComposerAccount {
  id: string;
  platform: 'youtube' | 'facebook' | 'instagram';
  account_name: string;
  username: string | null;
  connection_status: string;
}

interface PlatformDraftState {
  mode: 'draft' | 'scheduled' | 'immediate';
  localDateTime: string;
  title: string;
  description: string;
  caption: string;
  tags: string;
  categoryId: string;
  privacyStatus: 'public' | 'unlisted' | 'private';
  mediaOverride: { id: string; name: string; mimeType: string } | null;
}

function defaultDraftState(): PlatformDraftState {
  return {
    mode: 'scheduled',
    localDateTime: '',
    title: '',
    description: '',
    caption: '',
    tags: '',
    categoryId: '22',
    privacyStatus: 'private',
    mediaOverride: null,
  };
}

export function PostComposer({
  accounts,
  driveConnected,
  pickerConfig,
  timezone,
}: {
  accounts: ComposerAccount[];
  driveConnected: boolean;
  pickerConfig: GooglePickerConfig;
  timezone: string;
}) {
  const [contentName, setContentName] = useState('');
  const [mediaType, setMediaType] = useState<'video' | 'image' | 'text' | 'reel' | 'carousel'>('video');
  const [defaultMedia, setDefaultMedia] = useState<{
    id: string;
    name: string;
    mimeType: string;
  } | null>(null);
  const [selectedIds, setSelectedIds] = useState<string[]>(
    accounts.length > 0 ? [accounts[0].id] : [],
  );
  const [configs, setConfigs] = useState<Record<string, PlatformDraftState>>(() =>
    Object.fromEntries(accounts.map((a) => [a.id, defaultDraftState()])),
  );

  const [mediaPickerTarget, setMediaPickerTarget] = useState<'default' | string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  function toggleAccount(id: string) {
    setSelectedIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id],
    );
    setConfigs((prev) => (prev[id] ? prev : { ...prev, [id]: defaultDraftState() }));
  }

  function updateConfig(id: string, patch: Partial<PlatformDraftState>) {
    setConfigs((prev) => ({
      ...prev,
      [id]: { ...(prev[id] ?? defaultDraftState()), ...patch },
    }));
  }

  async function handleMediaPicked(file: MediaFileItem) {
    setError(null);
    let dbMediaId = file.id;
    if (!dbMediaId) {
      const res = await fetch('/api/media/complete', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          googleDriveFileId: file.googleDriveFileId,
          folderId: file.folderId || undefined,
        }),
      });
      const body = (await res.json()) as { file?: { id: string }; error?: string };
      if (!res.ok || !body.file?.id) {
        setError(body.error ?? 'Failed to register selected Google Drive file');
        return;
      }
      dbMediaId = body.file.id;
    }

    const picked = { id: dbMediaId, name: file.name, mimeType: file.mimeType };
    if (mediaPickerTarget === 'default') {
      setDefaultMedia(picked);
      if (file.mimeType.startsWith('video/')) setMediaType('video');
      else if (file.mimeType.startsWith('image/')) setMediaType('image');
    } else if (mediaPickerTarget) {
      updateConfig(mediaPickerTarget, { mediaOverride: picked });
    }
    setMediaPickerTarget(null);
  }

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    setError(null);
    setSuccess(null);

    if (selectedIds.length === 0) {
      setError('Select at least one connected social account.');
      return;
    }

    setSubmitting(true);
    try {
      const platforms = selectedIds.map((accountId) => {
        const account = accounts.find((a) => a.id === accountId)!;
        const cfg = configs[accountId] ?? defaultDraftState();

        let scheduledAtUtc: string | null = null;
        if (cfg.mode === 'scheduled') {
          if (!cfg.localDateTime) {
            throw new Error(`Choose a schedule date & time for ${account.account_name}`);
          }
          scheduledAtUtc = zonedLocalToUtcIso(cfg.localDateTime, timezone);
        }

        const tags = cfg.tags
          .split(',')
          .map((t) => t.trim())
          .filter(Boolean);

        return {
          social_account_id: account.id,
          platform: account.platform,
          mode: cfg.mode,
          media_file_id: cfg.mediaOverride?.id ?? defaultMedia?.id ?? null,
          title: cfg.title.trim() || null,
          description: cfg.description.trim() || null,
          caption: cfg.caption.trim() || null,
          scheduled_at: scheduledAtUtc,
          platform_options:
            account.platform === 'youtube'
              ? {
                  tags,
                  category_id: cfg.categoryId,
                  privacy_status: cfg.privacyStatus,
                }
              : {},
        };
      });

      const res = await fetch('/api/posts', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          content_name: contentName.trim(),
          media_type: mediaType,
          default_media_file_id: defaultMedia?.id ?? null,
          platforms,
        }),
      });

      const body = (await res.json()) as {
        error?: string;
        platforms?: Array<{ publishing_status: string }>;
      };
      if (!res.ok) {
        setError(body.error ?? 'Failed to save post');
        return;
      }

      setSuccess(
        `Saved ${body.platforms?.length ?? platforms.length} platform job(s). View progress in Calendar or Publishing History.`,
      );
      setContentName('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to submit post');
    } finally {
      setSubmitting(false);
    }
  }

  if (accounts.length === 0) {
    return (
      <div className="rounded-2xl border border-slate-200 bg-white p-8 text-center shadow-sm">
        <h2 className="text-lg font-semibold text-slate-900">Connect a Social Account First</h2>
        <p className="mx-auto mt-2 max-w-md text-sm text-slate-600">
          Connect your YouTube channel (and Google Drive for video files) before creating or
          scheduling posts.
        </p>
        <Link
          href="/accounts"
          className="mt-5 inline-flex items-center gap-2 rounded-lg bg-slate-900 px-4 py-2.5 text-sm font-medium text-white hover:bg-slate-800"
        >
          Go to Connected Accounts
        </Link>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <form onSubmit={handleSubmit} className="space-y-6">
        {/* Core post info + default Drive media */}
        <section className="space-y-4 rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
          <h2 className="text-base font-semibold text-slate-900">1. Post Details &amp; Media</h2>
          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <label htmlFor="content-name" className="mb-1 block text-xs font-medium text-slate-700">
                Internal Content Name
              </label>
              <input
                id="content-name"
                type="text"
                required
                value={contentName}
                onChange={(e) => setContentName(e.target.value)}
                placeholder="e.g. Week 1 Product Walkthrough"
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900"
              />
            </div>

            <div>
              <label htmlFor="media-type" className="mb-1 block text-xs font-medium text-slate-700">
                Media Type
              </label>
              <select
                id="media-type"
                value={mediaType}
                onChange={(e) => setMediaType(e.target.value as typeof mediaType)}
                className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900"
              >
                <option value="video">Video</option>
                <option value="image">Image</option>
                <option value="reel">Reel / Short</option>
                <option value="carousel">Carousel</option>
                <option value="text">Text Only</option>
              </select>
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 bg-slate-50 p-4">
            <div className="flex items-center gap-3 text-sm">
              <Film className="h-5 w-5 text-slate-500" />
              {defaultMedia ? (
                <div>
                  <p className="font-medium text-slate-900">{defaultMedia.name}</p>
                  <p className="text-xs text-slate-500">{defaultMedia.mimeType}</p>
                </div>
              ) : (
                <p className="text-slate-600">No default Google Drive media selected</p>
              )}
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setMediaPickerTarget('default')}
                className="inline-flex items-center gap-2 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100"
              >
                <FolderOpen className="h-3.5 w-3.5" />
                {defaultMedia ? 'Change Drive Media' : 'Select / Upload from Drive'}
              </button>
              {defaultMedia && (
                <button
                  type="button"
                  onClick={() => setDefaultMedia(null)}
                  className="rounded-lg px-2 py-1.5 text-xs text-slate-500 hover:bg-slate-200"
                >
                  Clear
                </button>
              )}
            </div>
          </div>
        </section>

        {/* Account Selection */}
        <section className="space-y-3 rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
          <h2 className="text-base font-semibold text-slate-900">2. Target Connected Accounts</h2>
          <div className="flex flex-wrap gap-2">
            {accounts.map((acc) => {
              const checked = selectedIds.includes(acc.id);
              return (
                <button
                  key={acc.id}
                  type="button"
                  onClick={() => toggleAccount(acc.id)}
                  className={`rounded-xl border px-3.5 py-2 text-left text-xs transition ${
                    checked
                      ? 'border-slate-900 bg-slate-900 text-white'
                      : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                  }`}
                >
                  <p className="font-semibold">
                    {acc.platform.toUpperCase()} · {acc.account_name}
                  </p>
                  {acc.username && (
                    <p className={checked ? 'text-slate-300' : 'text-slate-500'}>{acc.username}</p>
                  )}
                </button>
              );
            })}
          </div>
        </section>

        {/* Per-Account Independent Customization */}
        {selectedIds.map((accountId) => {
          const acc = accounts.find((a) => a.id === accountId);
          if (!acc) return null;
          const cfg = configs[accountId] ?? defaultDraftState();

          return (
            <section
              key={accountId}
              className="space-y-4 rounded-2xl border border-slate-200 bg-white p-6 shadow-sm"
            >
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-3">
                <div>
                  <h3 className="text-sm font-semibold text-slate-900">
                    {acc.platform.toUpperCase()} — {acc.account_name}
                  </h3>
                  <p className="text-xs text-slate-500">
                    Customize content, media override, and schedule independently ({timezone}).
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setMediaPickerTarget(accountId)}
                  className="rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100"
                >
                  {cfg.mediaOverride ? `Override: ${cfg.mediaOverride.name}` : 'Override Media'}
                </button>
              </div>

              {acc.platform === 'youtube' ? (
                <div className="space-y-3">
                  <div>
                    <label className="mb-1 flex justify-between text-xs font-medium text-slate-700">
                      <span>YouTube Video Title</span>
                      <span className="text-slate-400">{cfg.title.length}/100</span>
                    </label>
                    <input
                      type="text"
                      maxLength={100}
                      value={cfg.title}
                      onChange={(e) => updateConfig(accountId, { title: e.target.value })}
                      placeholder="Enter video title (required to schedule/publish)"
                      className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-medium text-slate-700">
                      Description
                    </label>
                    <textarea
                      rows={3}
                      value={cfg.description}
                      onChange={(e) => updateConfig(accountId, { description: e.target.value })}
                      placeholder="Video description, links, chapters..."
                      className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900"
                    />
                  </div>
                  <div className="grid gap-3 sm:grid-cols-3">
                    <div>
                      <label className="mb-1 block text-xs font-medium text-slate-700">
                        Tags (comma-separated)
                      </label>
                      <input
                        type="text"
                        value={cfg.tags}
                        onChange={(e) => updateConfig(accountId, { tags: e.target.value })}
                        placeholder="automation, tutorial, youtube"
                        className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900"
                      />
                    </div>
                    <div>
                      <label className="mb-1 block text-xs font-medium text-slate-700">
                        Category
                      </label>
                      <select
                        value={cfg.categoryId}
                        onChange={(e) => updateConfig(accountId, { categoryId: e.target.value })}
                        className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900"
                      >
                        {YOUTUBE_CATEGORIES.map((cat) => (
                          <option key={cat.id} value={cat.id}>
                            {cat.label}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label className="mb-1 block text-xs font-medium text-slate-700">
                        Privacy Status
                      </label>
                      <select
                        value={cfg.privacyStatus}
                        onChange={(e) =>
                          updateConfig(accountId, {
                            privacyStatus: e.target.value as 'public' | 'unlisted' | 'private',
                          })
                        }
                        className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900"
                      >
                        <option value="private">Private</option>
                        <option value="unlisted">Unlisted</option>
                        <option value="public">Public</option>
                      </select>
                    </div>
                  </div>
                </div>
              ) : (
                <div>
                  <label className="mb-1 block text-xs font-medium text-slate-700">Caption</label>
                  <textarea
                    rows={3}
                    value={cfg.caption}
                    onChange={(e) => updateConfig(accountId, { caption: e.target.value })}
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900"
                  />
                </div>
              )}

              {/* Independent publish timing */}
              <div className="grid gap-3 border-t border-slate-100 pt-3 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block text-xs font-medium text-slate-700">
                    Publishing Action
                  </label>
                  <select
                    value={cfg.mode}
                    onChange={(e) =>
                      updateConfig(accountId, {
                        mode: e.target.value as 'draft' | 'scheduled' | 'immediate',
                      })
                    }
                    className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900"
                  >
                    <option value="scheduled">Schedule for Date &amp; Time</option>
                    <option value="immediate">Publish Immediately</option>
                    <option value="draft">Save as Draft</option>
                  </select>
                </div>

                {cfg.mode === 'scheduled' && (
                  <div>
                    <label className="mb-1 block text-xs font-medium text-slate-700">
                      Schedule Time ({timezone})
                    </label>
                    <input
                      type="datetime-local"
                      value={cfg.localDateTime}
                      onChange={(e) => updateConfig(accountId, { localDateTime: e.target.value })}
                      className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900"
                    />
                  </div>
                )}
              </div>
            </section>
          );
        })}

        {error && (
          <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
            {error}
          </div>
        )}
        {success && (
          <div className="flex items-center gap-2 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800">
            <CheckCircle2 className="h-4 w-4 shrink-0" />
            <span>{success}</span>
          </div>
        )}

        <div className="flex flex-wrap items-center gap-3">
          <button
            type="submit"
            disabled={submitting}
            className="inline-flex items-center gap-2 rounded-lg bg-slate-900 px-5 py-2.5 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-60"
          >
            {selectedIds.some((id) => configs[id]?.mode === 'immediate') ? (
              <Send className="h-4 w-4" />
            ) : (
              <CalendarClock className="h-4 w-4" />
            )}
            {submitting ? 'Submitting...' : 'Save & Schedule Post'}
          </button>
          <Link href="/calendar" className="text-xs font-medium text-slate-600 hover:text-slate-900">
            Open Calendar →
          </Link>
        </div>
      </form>

      {/* Media Library Picker Modal */}
      {mediaPickerTarget !== null && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-4">
          <div className="max-h-[85vh] w-full max-w-4xl overflow-y-auto rounded-2xl bg-slate-50 p-6 shadow-xl">
            <div className="mb-4 flex items-center justify-between">
              <h2 className="text-base font-semibold text-slate-900">
                Select or Upload Google Drive Media
              </h2>
              <button
                type="button"
                onClick={() => setMediaPickerTarget(null)}
                className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-200"
                aria-label="Close media selector"
              >
                <X className="h-5 w-5" />
              </button>
            </div>
            <MediaLibrary
              connected={driveConnected}
              pickerConfig={pickerConfig}
              onSelectMedia={(file) => void handleMediaPicked(file)}
            />
          </div>
        </div>
      )}
    </div>
  );
}
