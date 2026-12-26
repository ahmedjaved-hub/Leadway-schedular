'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';

export function MetaAccountActions({
  accounts,
}: {
  accounts: Array<{ id: string; account_name: string }>;
}) {
  const router = useRouter();
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function handleDisconnect(accountId: string) {
    setBusyId(accountId);
    setError(null);
    try {
      const res = await fetch(`/api/oauth/meta/${encodeURIComponent(accountId)}`, {
        method: 'DELETE',
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { error?: string };
        setError(body.error ?? 'Failed to disconnect Meta account');
        return;
      }
      router.refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to disconnect Meta account');
    } finally {
      setBusyId(null);
    }
  }

  return (
    <div className="mt-4 space-y-2 border-t border-slate-100 pt-3">
      <div className="flex flex-wrap items-center gap-2">
        <a
          href="/api/oauth/meta/start"
          className="rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-slate-800"
        >
          {accounts.length > 0 ? 'Connect / Reconnect Meta' : 'Connect Meta'}
        </a>
        {accounts.map((acc) => (
          <button
            key={acc.id}
            type="button"
            onClick={() => void handleDisconnect(acc.id)}
            disabled={busyId === acc.id}
            className="rounded-lg border border-red-200 bg-white px-2.5 py-1.5 text-xs font-medium text-red-700 hover:bg-red-50 disabled:opacity-60"
          >
            {busyId === acc.id ? 'Removing...' : `Disconnect ${acc.account_name}`}
          </button>
        ))}
      </div>
      <p className="text-[11px] text-slate-500">
        Publishing to owned Pages &amp; linked Instagram Business/Creator accounts works in Live
        Mode Standard Access.
      </p>
      {error && <p className="text-xs text-red-600">{error}</p>}
    </div>
  );
}
