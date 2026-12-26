import { createServerSupabaseClient } from '@/lib/supabase/server';
import { DriveAccountActions } from '@/components/accounts/drive-account-actions';
import { MetaAccountActions } from '@/components/accounts/meta-account-actions';
import { YouTubeAccountActions } from '@/components/accounts/youtube-account-actions';
import type { SocialAccountRow } from '@/lib/db/types';

const OAUTH_ERROR_GUIDANCE: Record<string, string> = {
  no_pages_found:
    'No Facebook Pages were returned. Make sure you manage at least one Facebook Page and select it on the Meta consent screen.',
  missing_permissions:
    'Required Meta publishing permissions (Pages list, engagement, and manage posts) were not granted. Reconnect and approve all requested permissions.',
  missing_meta_env:
    'META_APP_ID and META_APP_SECRET must be configured in your server environment before connecting Meta.',
  token_exchange_failed:
    'Meta rejected the OAuth token exchange. Verify your Valid OAuth Redirect URI and META_APP_SECRET.',
  access_denied: 'OAuth consent was cancelled or denied.',
};

const PLATFORMS = [
  {
    key: 'google_drive',
    name: 'Google Drive',
    subtitle: 'Primary media repository (drive.file + Google Picker)',
    phase: 'Phase 2',
    deferred: false,
  },
  {
    key: 'youtube',
    name: 'YouTube',
    subtitle: 'Channel publishing, comments, and analytics via Google OAuth',
    phase: 'Phase 3',
    deferred: false,
  },
  {
    key: 'facebook',
    name: 'Facebook Pages',
    subtitle: 'Meta Graph API (Live Mode, Standard Access)',
    phase: 'Phase 4',
    deferred: false,
  },
  {
    key: 'instagram',
    name: 'Instagram Business / Creator',
    subtitle: 'Official Instagram Graph API linked via Meta OAuth',
    phase: 'Phase 4',
    deferred: false,
  },
  {
    key: 'x',
    name: 'X (Twitter)',
    subtitle: 'Schema ready; integration intentionally deferred from v1',
    phase: 'Post-v1',
    deferred: true,
  },
] as const;

export default async function ConnectedAccountsPage({
  searchParams,
}: {
  searchParams: Promise<{ connected?: string; error?: string; warning?: string }>;
}) {
  const params = await searchParams;
  const supabase = await createServerSupabaseClient();
  const { data } = await supabase
    .from('social_accounts')
    .select(
      'id, platform, account_name, platform_account_id, username, connection_status, token_expiry',
    )
    .order('created_at', { ascending: false });

  const accounts = (data ?? []) as Pick<
    SocialAccountRow,
    | 'id'
    | 'platform'
    | 'account_name'
    | 'platform_account_id'
    | 'username'
    | 'connection_status'
    | 'token_expiry'
  >[];

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-slate-900">Connected Accounts</h1>
        <p className="mt-1 text-sm text-slate-600">
          OAuth tokens are encrypted with AES-256-GCM and stored exclusively in an unexposed
          database schema.
        </p>
      </div>

      {params.connected && (
        <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800">
          Connected <strong>{params.connected}</strong> successfully.
        </div>
      )}
      {params.warning === 'missing_instagram_scope' && (
        <div className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">
          Facebook Pages were connected, but Instagram publishing scopes (
          <code className="font-mono">instagram_basic</code>,{' '}
          <code className="font-mono">instagram_content_publish</code>) were not granted. Linked
          Instagram accounts were skipped — reconnect Meta and approve Instagram permissions to
          enable Instagram publishing.
        </div>
      )}
      {params.error && (
        <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
          OAuth connection did not complete: <code className="font-mono">{params.error}</code>.{' '}
          {OAUTH_ERROR_GUIDANCE[params.error] ??
            'Make sure all requested upload and publishing permissions are checked on the consent screen.'}
        </div>
      )}

      <div className="grid gap-4 md:grid-cols-2">
        {PLATFORMS.map((platform) => {
          const linked = accounts.filter((a) => a.platform === platform.key);
          const healthyCount = linked.filter((a) => a.connection_status === 'connected').length;
          const needsReconnect = linked.length > 0 && healthyCount < linked.length;
          return (
            <div
              key={platform.key}
              className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm"
            >
              <div className="flex items-start justify-between gap-3">
                <div>
                  <h2 className="text-base font-semibold text-slate-900">{platform.name}</h2>
                  <p className="mt-1 text-xs text-slate-500">{platform.subtitle}</p>
                </div>
                <span
                  className={`rounded-full px-2.5 py-0.5 text-xs font-medium ${
                    platform.deferred
                      ? 'bg-slate-100 text-slate-500'
                      : needsReconnect
                        ? 'bg-amber-50 text-amber-800'
                        : healthyCount > 0
                          ? 'bg-emerald-50 text-emerald-700'
                          : 'bg-blue-50 text-blue-700'
                  }`}
                >
                  {platform.deferred
                    ? 'Deferred'
                    : needsReconnect
                      ? 'Reconnect required'
                      : healthyCount > 0
                        ? `${healthyCount} connected`
                        : platform.phase}
                </span>
              </div>

              {linked.length > 0 && (
                <ul className="mt-4 space-y-2 border-t border-slate-100 pt-3 text-xs">
                  {linked.map((acc) => (
                    <li
                      key={acc.id}
                      className="flex items-center justify-between rounded-lg bg-slate-50 px-3 py-2"
                    >
                      <div>
                        <p className="font-medium text-slate-800">{acc.account_name}</p>
                        {acc.username && <p className="text-slate-500">{acc.username}</p>}
                      </div>
                      <span className="font-medium text-slate-700">{acc.connection_status}</span>
                    </li>
                  ))}
                </ul>
              )}

              {platform.key === 'google_drive' ? (
                <DriveAccountActions connected={linked.length > 0} />
              ) : platform.key === 'youtube' ? (
                <YouTubeAccountActions
                  accounts={linked.map((a) => ({ id: a.id, account_name: a.account_name }))}
                />
              ) : platform.key === 'facebook' || platform.key === 'instagram' ? (
                <MetaAccountActions
                  accounts={linked.map((a) => ({ id: a.id, account_name: a.account_name }))}
                />
              ) : linked.length === 0 ? (
                <p className="mt-4 border-t border-slate-100 pt-3 text-xs text-slate-500">
                  Deferred for a future release.
                </p>
              ) : null}
            </div>
          );
        })}
      </div>
    </div>
  );
}
