'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ExternalLink,
  Inbox,
  Info,
  Mail,
  MailOpen,
  RefreshCw,
  Search,
  Send,
  X,
} from 'lucide-react';
import { formatDateTimeInZone } from '@/lib/posts/time';
import {
  INBOX_STANDARD_ACCESS_NOTICE,
  formatAccountHandle,
  isSafeHttpUrl,
  summarizeInboxSyncPayload,
  type InboxAccountSummary,
  type InboxConversationItem,
  type InboxSummary,
} from '@/lib/inbox/schema';
import type { MessageRow, Platform } from '@/lib/db/types';

const PLATFORM_LABELS: Record<Platform, string> = {
  youtube: 'YouTube',
  facebook: 'Facebook',
  instagram: 'Instagram',
  x: 'X',
};

const PLATFORM_BADGE_CLASSES: Record<Platform, string> = {
  youtube: 'bg-red-50 text-red-700 border-red-200',
  facebook: 'bg-blue-50 text-blue-700 border-blue-200',
  instagram: 'bg-fuchsia-50 text-fuchsia-700 border-fuchsia-200',
  x: 'bg-slate-100 text-slate-700 border-slate-200',
};

interface SyncBannerState {
  kind: 'success' | 'error';
  message: string;
  warnings: string[];
}

export function UnifiedInbox({ timezone }: { timezone: string }) {
  const [platform, setPlatform] = useState<'all' | 'youtube' | 'facebook' | 'instagram'>('all');
  const [accountId, setAccountId] = useState<string>('');
  const [readStatus, setReadStatus] = useState<'all' | 'unread' | 'read'>('all');
  const [unansweredOnly, setUnansweredOnly] = useState(false);
  const [searchInput, setSearchInput] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');

  const [conversations, setConversations] = useState<InboxConversationItem[]>([]);
  const [accounts, setAccounts] = useState<InboxAccountSummary[]>([]);
  const [summary, setSummary] = useState<InboxSummary>({ total: 0, unread: 0, unanswered: 0 });
  const [listLoading, setListLoading] = useState(true);
  const [listError, setListError] = useState<string | null>(null);

  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [selectedConversation, setSelectedConversation] = useState<InboxConversationItem | null>(null);
  const [messages, setMessages] = useState<MessageRow[]>([]);
  const [threadLoading, setThreadLoading] = useState(false);
  const [threadError, setThreadError] = useState<string | null>(null);

  const [replyText, setReplyText] = useState('');
  const [replySending, setReplySending] = useState(false);
  const [replyError, setReplyError] = useState<string | null>(null);
  const [replyWarning, setReplyWarning] = useState<string | null>(null);
  const [togglingRead, setTogglingRead] = useState(false);

  const [syncing, setSyncing] = useState(false);
  const [syncBanner, setSyncBanner] = useState<SyncBannerState | null>(null);
  const [showAccessNotice, setShowAccessNotice] = useState(true);

  const selectedIdRef = useRef<string | null>(null);
  const listRequestSeq = useRef(0);
  const threadRequestSeq = useRef(0);

  useEffect(() => {
    selectedIdRef.current = selectedId;
  }, [selectedId]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedQuery(searchInput.trim());
    }, 250);
    return () => window.clearTimeout(timer);
  }, [searchInput]);

  const filteredAccounts = useMemo(
    () => (platform === 'all' ? accounts : accounts.filter((a) => a.platform === platform)),
    [accounts, platform],
  );

  useEffect(() => {
    if (accountId && !filteredAccounts.some((a) => a.id === accountId)) {
      setAccountId('');
    }
  }, [accountId, filteredAccounts]);

  const loadInbox = useCallback(async () => {
    const seq = ++listRequestSeq.current;
    setListLoading(true);
    setListError(null);
    try {
      const params = new URLSearchParams();
      if (platform !== 'all') params.set('platform', platform);
      if (accountId) params.set('accountId', accountId);
      if (readStatus !== 'all') params.set('readStatus', readStatus);
      if (unansweredOnly) params.set('unansweredOnly', 'true');
      if (debouncedQuery) params.set('q', debouncedQuery);

      const res = await fetch(`/api/inbox?${params.toString()}`);
      const body = (await res.json()) as {
        conversations?: InboxConversationItem[];
        accounts?: InboxAccountSummary[];
        summary?: InboxSummary;
        error?: string;
      };

      if (seq !== listRequestSeq.current) return;
      if (!res.ok) {
        setListError(body.error ?? 'Failed to load inbox');
        return;
      }

      const nextConversations = body.conversations ?? [];
      setConversations(nextConversations);
      setAccounts(body.accounts ?? []);
      setSummary(
        body.summary ?? {
          total: nextConversations.length,
          unread: nextConversations.filter((c) => !c.read_status).length,
          unanswered: nextConversations.filter((c) => !c.is_answered).length,
        },
      );
    } catch (err) {
      if (seq !== listRequestSeq.current) return;
      setListError(err instanceof Error ? err.message : 'Unable to load inbox');
    } finally {
      if (seq === listRequestSeq.current) {
        setListLoading(false);
      }
    }
  }, [platform, accountId, readStatus, unansweredOnly, debouncedQuery]);

  useEffect(() => {
    void loadInbox();
  }, [loadInbox]);

  const updateConversationReadStateLocal = useCallback(
    (id: string, wasRead: boolean, nextRead: boolean) => {
      setConversations((prev) =>
        prev.map((c) => (c.id === id ? { ...c, read_status: nextRead } : c)),
      );
      if (wasRead !== nextRead) {
        const unreadDelta = nextRead ? -1 : 1;
        setSummary((prev) => ({
          ...prev,
          unread: Math.max(0, prev.unread + unreadDelta),
        }));
      }
      if (selectedIdRef.current === id) {
        setSelectedConversation((prev) =>
          prev && prev.id === id ? { ...prev, read_status: nextRead } : prev,
        );
      }
    },
    [],
  );

  const loadThread = useCallback(
    async (conv: { id: string }, autoMarkRead: boolean) => {
      const seq = ++threadRequestSeq.current;
      selectedIdRef.current = conv.id;
      setSelectedId(conv.id);
      setThreadLoading(true);
      setThreadError(null);
      setReplyError(null);
      setReplyWarning(null);

      try {
        const res = await fetch(`/api/inbox/${conv.id}`);
        const body = (await res.json()) as {
          conversation?: InboxConversationItem;
          messages?: MessageRow[];
          error?: string;
        };

        if (seq !== threadRequestSeq.current) return;
        if (!res.ok || !body.conversation) {
          setThreadError(body.error ?? 'Failed to load conversation');
          return;
        }

        const loadedConv = body.conversation;
        setSelectedConversation(loadedConv);
        setMessages(body.messages ?? []);

        if (autoMarkRead && !loadedConv.read_status) {
          const patchRes = await fetch(`/api/inbox/${loadedConv.id}`, {
            method: 'PATCH',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ read_status: true }),
          });
          if (patchRes.ok) {
            updateConversationReadStateLocal(loadedConv.id, false, true);
          }
        }
      } catch (err) {
        if (seq !== threadRequestSeq.current) return;
        setThreadError(err instanceof Error ? err.message : 'Unable to load conversation');
      } finally {
        if (seq === threadRequestSeq.current) {
          setThreadLoading(false);
        }
      }
    },
    [updateConversationReadStateLocal],
  );

  const handleToggleRead = async () => {
    if (!selectedConversation || togglingRead) return;
    const targetId = selectedConversation.id;
    const wasRead = selectedConversation.read_status;
    const nextRead = !wasRead;
    setTogglingRead(true);
    setThreadError(null);
    try {
      const res = await fetch(`/api/inbox/${targetId}`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ read_status: nextRead }),
      });
      const body = (await res.json()) as { error?: string };
      if (!res.ok) {
        if (selectedIdRef.current === targetId) {
          setThreadError(body.error ?? 'Failed to update read status');
        }
        return;
      }
      updateConversationReadStateLocal(targetId, wasRead, nextRead);
    } catch (err) {
      if (selectedIdRef.current === targetId) {
        setThreadError(err instanceof Error ? err.message : 'Unable to update read status');
      }
    } finally {
      setTogglingRead(false);
    }
  };

  const handleSendReply = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedConversation || !selectedConversation.can_reply || replySending) return;
    const trimmed = replyText.trim();
    if (!trimmed) {
      setReplyError('Reply message cannot be empty');
      return;
    }

    const targetId = selectedConversation.id;
    const wasRead = selectedConversation.read_status;
    const wasAnswered = selectedConversation.is_answered;

    setReplySending(true);
    setReplyError(null);
    setReplyWarning(null);
    try {
      const res = await fetch(`/api/inbox/${targetId}/reply`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ messageText: trimmed }),
      });
      const body = (await res.json()) as {
        ok?: boolean;
        message?: MessageRow | null;
        warning?: string;
        error?: string;
      };
      if (!res.ok) {
        if (selectedIdRef.current === targetId) {
          setReplyError(body.error ?? 'Failed to send reply');
        }
        return;
      }

      const nextWarning =
        typeof body.warning === 'string' && body.warning.trim() ? body.warning.trim() : null;
      const isStillSelected = selectedIdRef.current === targetId;
      if (isStillSelected) {
        setReplyText('');
      }

      if (body.message) {
        const newMsg = body.message;
        setConversations((prev) =>
          prev.map((c) =>
            c.id === targetId
              ? {
                  ...c,
                  is_answered: true,
                  read_status: true,
                  last_message_at: newMsg.message_timestamp,
                  latest_message: {
                    id: newMsg.id,
                    message_text: newMsg.message_text,
                    sender_name: newMsg.sender_name,
                    direction: newMsg.direction,
                    message_timestamp: newMsg.message_timestamp,
                  },
                }
              : c,
          ),
        );

        const unreadDelta = wasRead ? 0 : -1;
        const unansweredDelta = wasAnswered ? 0 : -1;
        if (unreadDelta !== 0 || unansweredDelta !== 0) {
          setSummary((prev) => ({
            ...prev,
            unread: Math.max(0, prev.unread + unreadDelta),
            unanswered: Math.max(0, prev.unanswered + unansweredDelta),
          }));
        }

        if (isStillSelected) {
          setMessages((prev) =>
            prev.some((m) => m.id === newMsg.id) ? prev : [...prev, newMsg],
          );
          setSelectedConversation((prev) =>
            prev && prev.id === targetId
              ? { ...prev, is_answered: true, read_status: true, last_message_at: newMsg.message_timestamp }
              : prev,
          );
        }
      } else {
        const tasks: Promise<unknown>[] = [loadInbox()];
        if (isStillSelected) {
          tasks.push(loadThread({ id: targetId }, false));
        }
        await Promise.all(tasks);
      }

      if (selectedIdRef.current === targetId) {
        setReplyWarning(nextWarning);
      }
    } catch (err) {
      if (selectedIdRef.current === targetId) {
        setReplyError(err instanceof Error ? err.message : 'Unable to send reply');
      }
    } finally {
      setReplySending(false);
    }
  };

  const handleSyncNow = async () => {
    if (syncing) return;
    setSyncing(true);
    setSyncBanner(null);
    try {
      const payload: Record<string, string> = {};
      if (accountId) payload.accountId = accountId;
      if (platform !== 'all') payload.platform = platform;

      const res = await fetch('/api/inbox/sync', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const body = (await res.json().catch(() => null)) as Record<string, unknown> | null;
      if (!res.ok) {
        setSyncBanner({
          kind: 'error',
          message:
            typeof body?.error === 'string' && body.error
              ? body.error
              : 'Inbox sync failed. Check n8n WF08 and VPS connectivity.',
          warnings: [],
        });
      } else {
        const { message, warnings } = summarizeInboxSyncPayload(body);
        setSyncBanner({ kind: 'success', message, warnings });
      }

      await loadInbox();
      const currentSelectedId = selectedIdRef.current;
      if (currentSelectedId) {
        await loadThread({ id: currentSelectedId }, false);
      }
    } catch (err) {
      setSyncBanner({
        kind: 'error',
        message: err instanceof Error ? err.message : 'Unable to reach inbox sync endpoint',
        warnings: [],
      });
    } finally {
      setSyncing(false);
    }
  };

  const activeAccountLabel = (conv: InboxConversationItem) => {
    const acc = conv.social_accounts;
    if (!acc) return PLATFORM_LABELS[conv.platform] ?? conv.platform;
    const handle = formatAccountHandle(acc.username);
    return handle ? `${acc.account_name} (${handle})` : acc.account_name;
  };

  return (
    <div className="space-y-4">
      {/* Header card */}
      <div className="flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
        <div>
          <div className="flex flex-wrap items-center gap-2.5">
            <h1 className="text-2xl font-bold text-slate-900">Unified Inbox</h1>
            <span className="inline-flex items-center rounded-full bg-blue-50 px-2.5 py-0.5 text-xs font-medium text-blue-700">
              {summary.unread} Unread
            </span>
            <span className="inline-flex items-center rounded-full bg-amber-50 px-2.5 py-0.5 text-xs font-medium text-amber-800">
              {summary.unanswered} Unanswered
            </span>
          </div>
          <p className="mt-1 text-sm text-slate-600">
            YouTube comments &amp; replies and supported Facebook/Instagram engagement threads.
          </p>
        </div>

        <div className="flex items-center gap-2">
          {!showAccessNotice && (
            <button
              type="button"
              onClick={() => setShowAccessNotice(true)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-100"
            >
              <Info className="h-3.5 w-3.5" />
              Access Limits
            </button>
          )}
          <button
            type="button"
            onClick={() => void handleSyncNow()}
            disabled={syncing}
            className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-3.5 py-2 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-60"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${syncing ? 'animate-spin' : ''}`} />
            {syncing ? 'Syncing…' : 'Sync Now'}
          </button>
        </div>
      </div>

      {/* Meta Standard Access Limitation Banner */}
      {showAccessNotice && (
        <div className="flex items-start justify-between gap-3 rounded-xl border border-blue-200 bg-blue-50 px-4 py-3 text-xs text-blue-900">
          <div className="flex items-start gap-2.5">
            <Info className="mt-0.5 h-4 w-4 shrink-0 text-blue-600" />
            <p className="leading-relaxed">{INBOX_STANDARD_ACCESS_NOTICE}</p>
          </div>
          <button
            type="button"
            onClick={() => setShowAccessNotice(false)}
            aria-label="Dismiss access notice"
            className="rounded p-1 text-blue-700 hover:bg-blue-100"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {/* Sync Feedback Banner */}
      {syncBanner && (
        <div
          className={`flex items-start justify-between gap-3 rounded-xl border px-4 py-3 text-xs ${
            syncBanner.kind === 'error'
              ? 'border-red-200 bg-red-50 text-red-800'
              : 'border-emerald-200 bg-emerald-50 text-emerald-900'
          }`}
        >
          <div className="space-y-1">
            <div className="flex items-center gap-2 font-medium">
              {syncBanner.kind === 'error' ? (
                <AlertTriangle className="h-4 w-4 shrink-0 text-red-600" />
              ) : (
                <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-600" />
              )}
              <span>{syncBanner.message}</span>
            </div>
            {syncBanner.warnings.length > 0 && (
              <ul className="list-disc space-y-0.5 pl-6 text-[11px] text-amber-900">
                {syncBanner.warnings.map((w, idx) => (
                  <li key={`${w}-${idx}`}>{w}</li>
                ))}
              </ul>
            )}
          </div>
          <button
            type="button"
            onClick={() => setSyncBanner(null)}
            aria-label="Dismiss sync status"
            className="rounded p-1 opacity-70 hover:opacity-100"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {/* Filter Bar */}
      <div className="flex flex-wrap items-center gap-3 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
        <div className="flex rounded-lg bg-slate-100 p-1 text-xs">
          {(['all', 'youtube', 'facebook', 'instagram'] as const).map((p) => (
            <button
              key={p}
              type="button"
              onClick={() => setPlatform(p)}
              className={`rounded-md px-3 py-1 font-medium transition-colors ${
                platform === p ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              {p === 'all' ? 'All' : PLATFORM_LABELS[p]}
            </button>
          ))}
        </div>

        <select
          aria-label="Filter by account"
          value={accountId}
          onChange={(e) => setAccountId(e.target.value)}
          className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs text-slate-900"
        >
          <option value="">All Accounts</option>
          {filteredAccounts.map((acc) => (
            <option key={acc.id} value={acc.id}>
              {PLATFORM_LABELS[acc.platform]} — {acc.account_name}
            </option>
          ))}
        </select>

        <select
          aria-label="Filter by read status"
          value={readStatus}
          onChange={(e) => setReadStatus(e.target.value as 'all' | 'unread' | 'read')}
          className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs text-slate-900"
        >
          <option value="all">All Statuses</option>
          <option value="unread">Unread</option>
          <option value="read">Read</option>
        </select>

        <label className="inline-flex cursor-pointer items-center gap-2 text-xs font-medium text-slate-700">
          <input
            type="checkbox"
            checked={unansweredOnly}
            onChange={(e) => setUnansweredOnly(e.target.checked)}
            className="h-3.5 w-3.5 rounded border-slate-300 text-slate-900 focus:ring-slate-900"
          />
          Unanswered only
        </label>

        <div className="relative ml-auto min-w-[200px] flex-1 sm:max-w-xs">
          <Search className="pointer-events-none absolute left-2.5 top-2 h-3.5 w-3.5 text-slate-400" />
          <input
            type="search"
            value={searchInput}
            onChange={(e) => setSearchInput(e.target.value)}
            placeholder="Search sender, post ID, message…"
            className="w-full rounded-lg border border-slate-300 bg-white py-1.5 pl-8 pr-3 text-xs text-slate-900 placeholder:text-slate-400 focus:border-slate-500 focus:outline-none"
          />
        </div>
      </div>

      {listError && (
        <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-xs text-red-700">
          {listError}
        </div>
      )}

      {/* 2-Column Inbox Body */}
      <div className="grid gap-4 lg:grid-cols-[380px_minmax(0,1fr)]">
        {/* Left Pane: Conversations List */}
        <div className="flex flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm">
          <div className="flex items-center justify-between border-b border-slate-100 px-4 py-3 text-xs font-semibold text-slate-700">
            <span>Conversations ({conversations.length})</span>
            <button
              type="button"
              onClick={() => void loadInbox()}
              className="inline-flex items-center gap-1 text-[11px] font-medium text-slate-500 hover:text-slate-800"
            >
              <RefreshCw className={`h-3 w-3 ${listLoading ? 'animate-spin' : ''}`} />
              Reload
            </button>
          </div>

          <div className="max-h-[680px] flex-1 overflow-y-auto divide-y divide-slate-100">
            {listLoading ? (
              <p className="p-6 text-sm text-slate-500">Loading conversations…</p>
            ) : conversations.length === 0 ? (
              <div className="flex flex-col items-center justify-center gap-2 p-8 text-center">
                <Inbox className="h-8 w-8 text-slate-300" />
                <p className="text-sm font-medium text-slate-700">No conversations found</p>
                <p className="text-xs text-slate-500">
                  Try adjusting your filters or click Sync Now to pull recent comments.
                </p>
              </div>
            ) : (
              conversations.map((conv) => {
                const isSelected = conv.id === selectedId;
                return (
                  <button
                    key={conv.id}
                    type="button"
                    onClick={() => void loadThread(conv, true)}
                    className={`w-full space-y-1.5 px-4 py-3.5 text-left transition-colors hover:bg-slate-50 ${
                      isSelected ? 'border-l-2 border-slate-900 bg-slate-50' : ''
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex min-w-0 items-center gap-1.5">
                        {!conv.read_status && (
                          <span
                            title="Unread"
                            className="h-2 w-2 shrink-0 rounded-full bg-blue-600"
                          />
                        )}
                        <span
                          className={`shrink-0 rounded border px-1.5 py-0.5 text-[10px] font-semibold uppercase ${
                            PLATFORM_BADGE_CLASSES[conv.platform]
                          }`}
                        >
                          {PLATFORM_LABELS[conv.platform]}
                        </span>
                        <span className="shrink-0 rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-medium text-slate-700">
                          {conv.conversation_type === 'dm' ? 'DM' : 'Comment'}
                        </span>
                      </div>
                      <span className="shrink-0 text-[11px] text-slate-400">
                        {formatDateTimeInZone(conv.last_message_at ?? conv.created_at, timezone)}
                      </span>
                    </div>

                    <div className="flex items-center justify-between gap-2">
                      <p
                        className={`truncate text-xs ${
                          conv.read_status ? 'font-medium text-slate-800' : 'font-bold text-slate-950'
                        }`}
                      >
                        {conv.sender_name || 'Unknown sender'}
                      </p>
                      {!conv.is_answered && (
                        <span className="shrink-0 rounded-full bg-amber-50 px-2 py-0.5 text-[10px] font-medium text-amber-800">
                          Unanswered
                        </span>
                      )}
                    </div>

                    <p className="truncate text-[11px] text-slate-500">
                      {conv.social_accounts?.account_name ?? 'Connected Account'}
                    </p>

                    <p className="line-clamp-2 text-xs text-slate-600">
                      {conv.latest_message?.message_text || '(No message text)'}
                    </p>
                  </button>
                );
              })
            )}
          </div>
        </div>

        {/* Right Pane: Conversation Thread */}
        <div className="flex min-h-[540px] max-h-[730px] flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm">
          {!selectedId ? (
            <div className="flex flex-1 flex-col items-center justify-center gap-2 p-10 text-center">
              <Inbox className="h-10 w-10 text-slate-300" />
              <p className="text-sm font-medium text-slate-700">Select a conversation</p>
              <p className="max-w-sm text-xs text-slate-500">
                Choose a comment or message thread from the left to inspect its full history and reply.
              </p>
            </div>
          ) : threadLoading ? (
            <div className="flex flex-1 items-center justify-center p-8 text-sm text-slate-500">
              Loading conversation…
            </div>
          ) : threadError && !selectedConversation ? (
            <div className="p-6">
              <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-xs text-red-700">
                {threadError}
              </div>
            </div>
          ) : selectedConversation ? (
            <>
              {/* Thread Header */}
              <div className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-100 px-5 py-4">
                <div className="space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <h2 className="text-base font-semibold text-slate-900">
                      {selectedConversation.sender_name || 'Unknown sender'}
                    </h2>
                    <span
                      className={`rounded border px-2 py-0.5 text-[10px] font-semibold uppercase ${
                        PLATFORM_BADGE_CLASSES[selectedConversation.platform]
                      }`}
                    >
                      {PLATFORM_LABELS[selectedConversation.platform]}
                    </span>
                    <span className="rounded bg-slate-100 px-2 py-0.5 text-[10px] font-medium text-slate-700">
                      {selectedConversation.conversation_type === 'dm' ? 'DM' : 'Comment'}
                    </span>
                    {!selectedConversation.is_answered && (
                      <span className="rounded-full bg-amber-50 px-2 py-0.5 text-[10px] font-medium text-amber-800">
                        Unanswered
                      </span>
                    )}
                  </div>
                  <p className="text-xs text-slate-500">{activeAccountLabel(selectedConversation)}</p>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  {isSafeHttpUrl(selectedConversation.associated_post_url) && (
                    <a
                      href={selectedConversation.associated_post_url as string}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
                    >
                      View Post
                      <ExternalLink className="h-3 w-3" />
                    </a>
                  )}
                  <button
                    type="button"
                    disabled={togglingRead}
                    onClick={() => void handleToggleRead()}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-60"
                  >
                    {selectedConversation.read_status ? (
                      <>
                        <Mail className="h-3.5 w-3.5" />
                        Mark Unread
                      </>
                    ) : (
                      <>
                        <MailOpen className="h-3.5 w-3.5" />
                        Mark Read
                      </>
                    )}
                  </button>
                </div>
              </div>

              {threadError && (
                <div className="mx-5 mt-3 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">
                  {threadError}
                </div>
              )}

              {/* Message Bubbles */}
              <div className="flex-1 space-y-3 overflow-y-auto px-5 py-4">
                {messages.length === 0 ? (
                  <p className="text-xs text-slate-500">No messages recorded in this thread yet.</p>
                ) : (
                  messages.map((msg) => {
                    const isOutbound = msg.direction === 'outbound';
                    return (
                      <div
                        key={msg.id}
                        className={`flex flex-col ${isOutbound ? 'items-end' : 'items-start'}`}
                      >
                        <div
                          className={`max-w-[82%] rounded-2xl px-4 py-2.5 text-xs shadow-sm ${
                            isOutbound
                              ? 'rounded-br-sm bg-slate-900 text-white'
                              : 'rounded-bl-sm bg-slate-100 text-slate-900'
                          }`}
                        >
                          <p
                            className={`mb-1 text-[10px] font-semibold ${
                              isOutbound ? 'text-slate-300' : 'text-slate-500'
                            }`}
                          >
                            {msg.sender_name || (isOutbound ? 'You' : selectedConversation.sender_name || 'Sender')}
                          </p>
                          <p className="whitespace-pre-wrap break-words leading-relaxed">
                            {msg.message_text || '(Empty message)'}
                          </p>
                        </div>
                        <span className="mt-1 px-1 text-[10px] text-slate-400">
                          {formatDateTimeInZone(msg.message_timestamp, timezone)}
                        </span>
                      </div>
                    );
                  })
                )}
              </div>

              {/* Reply Composer or Limitation Notice */}
              <div className="border-t border-slate-100 bg-slate-50/60 p-4">
                {!selectedConversation.can_reply && (
                  <div className="mb-3 flex items-start gap-2 rounded-xl border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-xs text-amber-900">
                    <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" />
                    <p className="leading-relaxed">
                      {selectedConversation.limitation_note ||
                        'Replies are not supported on this conversation under current platform permissions.'}
                    </p>
                  </div>
                )}

                {replyWarning && (
                  <div className="mb-3 flex items-start gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">
                    <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-600" />
                    <span>{replyWarning}</span>
                  </div>
                )}

                {replyError && (
                  <div className="mb-3 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">
                    {replyError}
                  </div>
                )}

                <form onSubmit={(e) => void handleSendReply(e)} className="space-y-2">
                  <textarea
                    rows={3}
                    maxLength={2000}
                    disabled={!selectedConversation.can_reply || replySending}
                    value={replyText}
                    onChange={(e) => setReplyText(e.target.value)}
                    placeholder={
                      selectedConversation.can_reply
                        ? 'Write your reply…'
                        : 'Replying is disabled for this conversation.'
                    }
                    className="w-full resize-none rounded-xl border border-slate-300 bg-white px-3.5 py-2.5 text-xs text-slate-900 placeholder:text-slate-400 focus:border-slate-500 focus:outline-none disabled:cursor-not-allowed disabled:bg-slate-100 disabled:text-slate-400"
                  />
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[11px] text-slate-500">{replyText.length} / 2000</span>
                    <button
                      type="submit"
                      disabled={
                        !selectedConversation.can_reply ||
                        replySending ||
                        replyText.trim().length === 0
                      }
                      className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-3.5 py-2 text-xs font-medium text-white hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      <Send className="h-3.5 w-3.5" />
                      {replySending ? 'Sending…' : 'Send Reply'}
                    </button>
                  </div>
                </form>
              </div>
            </>
          ) : null}
        </div>
      </div>
    </div>
  );
}
