import { getServerEnv } from '@/lib/env';
import { encryptToken } from '@/lib/security/crypto';
import { redactSensitive } from '@/lib/security/redaction';
import { createAdminSupabaseClient } from '@/lib/supabase/admin';

export const META_OAUTH_STATE_COOKIE = 'lw_meta_oauth_state';
export const DEFAULT_META_GRAPH_VERSION = 'v25.0';
const DEFAULT_LONG_LIVED_EXPIRES_IN_SEC = 5184000; // 60 days
const MAX_ACCOUNTS_PAGES = 10;

export const META_OAUTH_SCOPES = [
  'pages_show_list',
  'pages_read_engagement',
  'pages_manage_posts',
  'pages_read_user_content',
  'pages_manage_engagement',
  'read_insights',
  'instagram_basic',
  'instagram_content_publish',
  'instagram_manage_comments',
  'instagram_manage_insights',
] as const;

const REQUIRED_FACEBOOK_SCOPES = [
  'pages_show_list',
  'pages_read_engagement',
  'pages_manage_posts',
] as const;

const REQUIRED_INSTAGRAM_SCOPES = [
  'instagram_basic',
  'instagram_content_publish',
] as const;

export interface DiscoveredFacebookPage {
  pageId: string;
  name: string;
  username: string | null;
  pageAccessToken: string;
  tasks: string[];
  linkedInstagramId: string | null;
}

export interface DiscoveredInstagramAccount {
  igUserId: string;
  username: string | null;
  name: string;
  linkedPageId: string;
  linkedPageName: string;
  linkedPageTasks: string[];
}

export function buildMetaAuthorizeUrl(params: {
  appId: string;
  redirectUri: string;
  state: string;
  graphVersion?: string;
  loginConfigId?: string;
}): string {
  const version = params.graphVersion || DEFAULT_META_GRAPH_VERSION;
  const url = new URL(`https://www.facebook.com/${version}/dialog/oauth`);
  url.searchParams.set('client_id', params.appId);
  url.searchParams.set('redirect_uri', params.redirectUri);
  url.searchParams.set('state', params.state);
  url.searchParams.set('response_type', 'code');

  const configId = params.loginConfigId?.trim();
  if (configId) {
    url.searchParams.set('config_id', configId);
    url.searchParams.set('override_default_response_type', 'true');
  } else {
    url.searchParams.set('scope', META_OAUTH_SCOPES.join(','));
  }

  return url.toString();
}

interface MetaGraphErrorBody {
  error?: {
    message?: string;
    type?: string;
    code?: number;
  };
}

function formatMetaGraphError(prefix: string, status: number, body: MetaGraphErrorBody | null): string {
  const code = body?.error?.code;
  const msg = body?.error?.message ? redactSensitive(body.error.message) : '';
  const detail = [code ? `code ${code}` : '', msg].filter(Boolean).join(': ');
  return `${prefix} (${status}${detail ? ` - ${detail}` : ''})`;
}

export async function exchangeMetaCodeForLongLivedToken(params: {
  code: string;
  redirectUri: string;
  appId: string;
  appSecret: string;
  graphVersion?: string;
  fetchImpl?: typeof fetch;
}): Promise<{ accessToken: string; expiresIn: number; tokenExpiryIso: string }> {
  const version = params.graphVersion || DEFAULT_META_GRAPH_VERSION;
  const fetchImpl = params.fetchImpl ?? fetch;

  const tokenEndpoint = `https://graph.facebook.com/${version}/oauth/access_token`;
  const shortBody = new URLSearchParams({
    client_id: params.appId,
    redirect_uri: params.redirectUri,
    client_secret: params.appSecret,
    code: params.code,
  });

  const shortRes = await fetchImpl(tokenEndpoint, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: shortBody.toString(),
  });
  const shortJson = (await shortRes.json().catch(() => null)) as
    | ({ access_token?: string } & MetaGraphErrorBody)
    | null;

  if (!shortRes.ok || !shortJson?.access_token) {
    throw new Error(formatMetaGraphError('Meta token exchange failed', shortRes.status, shortJson));
  }

  const longBody = new URLSearchParams({
    grant_type: 'fb_exchange_token',
    client_id: params.appId,
    client_secret: params.appSecret,
    fb_exchange_token: shortJson.access_token,
  });

  const longRes = await fetchImpl(tokenEndpoint, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: longBody.toString(),
  });
  const longJson = (await longRes.json().catch(() => null)) as
    | ({ access_token?: string; expires_in?: number } & MetaGraphErrorBody)
    | null;

  if (!longRes.ok || !longJson?.access_token) {
    throw new Error(
      formatMetaGraphError('Meta long-lived token exchange failed', longRes.status, longJson),
    );
  }

  const expiresIn =
    typeof longJson.expires_in === 'number' &&
    Number.isFinite(longJson.expires_in) &&
    longJson.expires_in > 0
      ? longJson.expires_in
      : DEFAULT_LONG_LIVED_EXPIRES_IN_SEC;

  const tokenExpiryIso = new Date(Date.now() + expiresIn * 1000).toISOString();

  return {
    accessToken: longJson.access_token,
    expiresIn,
    tokenExpiryIso,
  };
}

export async function fetchMetaGrantedPermissions(params: {
  accessToken: string;
  graphVersion?: string;
  fetchImpl?: typeof fetch;
}): Promise<string[]> {
  const version = params.graphVersion || DEFAULT_META_GRAPH_VERSION;
  const fetchImpl = params.fetchImpl ?? fetch;

  const res = await fetchImpl(`https://graph.facebook.com/${version}/me/permissions`, {
    headers: { Authorization: `Bearer ${params.accessToken}` },
  });
  const json = (await res.json().catch(() => null)) as
    | ({ data?: Array<{ permission?: string; status?: string }> } & MetaGraphErrorBody)
    | null;

  if (!res.ok) {
    throw new Error(formatMetaGraphError('Meta permissions lookup failed', res.status, json));
  }

  const granted = new Set<string>();
  for (const entry of json?.data ?? []) {
    if (entry.status === 'granted' && typeof entry.permission === 'string' && entry.permission) {
      granted.add(entry.permission);
    }
  }
  return Array.from(granted);
}

export function hasRequiredMetaPublishingScopes(granted: string[]): {
  ok: boolean;
  canPublishFacebook: boolean;
  canPublishInstagram: boolean;
  missingFacebookScopes: string[];
  missingInstagramScopes: string[];
} {
  const grantedSet = new Set(granted);
  const missingFacebookScopes = REQUIRED_FACEBOOK_SCOPES.filter((s) => !grantedSet.has(s));
  const missingInstagramScopes = REQUIRED_INSTAGRAM_SCOPES.filter((s) => !grantedSet.has(s));
  const canPublishFacebook = missingFacebookScopes.length === 0;
  const canPublishInstagram = missingInstagramScopes.length === 0;

  return {
    ok: canPublishFacebook,
    canPublishFacebook,
    canPublishInstagram,
    missingFacebookScopes,
    missingInstagramScopes,
  };
}

interface RawMetaAccountPage {
  id?: string;
  name?: string;
  username?: string;
  access_token?: string;
  tasks?: unknown;
  instagram_business_account?: {
    id?: string;
    username?: string;
    name?: string;
  };
}

function isSafeMetaGraphNextUrl(candidate: string): boolean {
  try {
    const parsed = new URL(candidate);
    return parsed.protocol === 'https:' && parsed.hostname === 'graph.facebook.com';
  } catch {
    return false;
  }
}

export async function discoverMetaPagesAndInstagram(params: {
  userAccessToken: string;
  graphVersion?: string;
  fetchImpl?: typeof fetch;
}): Promise<{
  pages: DiscoveredFacebookPage[];
  instagramAccounts: DiscoveredInstagramAccount[];
}> {
  const version = params.graphVersion || DEFAULT_META_GRAPH_VERSION;
  const fetchImpl = params.fetchImpl ?? fetch;

  const initialUrl = new URL(`https://graph.facebook.com/${version}/me/accounts`);
  initialUrl.searchParams.set(
    'fields',
    'id,name,username,access_token,tasks,instagram_business_account{id,username,name}',
  );
  initialUrl.searchParams.set('limit', '100');

  const pagesMap = new Map<string, DiscoveredFacebookPage>();
  const igMap = new Map<string, DiscoveredInstagramAccount>();

  let nextUrl: string | null = initialUrl.toString();

  for (let pageIdx = 0; pageIdx < MAX_ACCOUNTS_PAGES && nextUrl; pageIdx += 1) {
    const res = await fetchImpl(nextUrl, {
      headers: { Authorization: `Bearer ${params.userAccessToken}` },
    });
    const json = (await res.json().catch(() => null)) as
      | ({
          data?: RawMetaAccountPage[];
          paging?: { next?: string };
        } & MetaGraphErrorBody)
      | null;

    if (!res.ok) {
      throw new Error(formatMetaGraphError('Meta pages discovery failed', res.status, json));
    }

    for (const raw of json?.data ?? []) {
      if (!raw.id || !raw.access_token) continue;
      const tasks = Array.isArray(raw.tasks)
        ? raw.tasks.filter((t): t is string => typeof t === 'string')
        : [];
      const pageName = raw.name?.trim() || 'Facebook Page';
      const ig = raw.instagram_business_account;
      const linkedInstagramId = ig?.id ?? null;

      if (!pagesMap.has(raw.id)) {
        pagesMap.set(raw.id, {
          pageId: raw.id,
          name: pageName,
          username: raw.username?.trim() || null,
          pageAccessToken: raw.access_token,
          tasks,
          linkedInstagramId,
        });
      }

      if (ig?.id && !igMap.has(ig.id)) {
        const igUsername = ig.username?.trim() || null;
        igMap.set(ig.id, {
          igUserId: ig.id,
          username: igUsername,
          name: ig.name?.trim() || igUsername || 'Instagram Account',
          linkedPageId: raw.id,
          linkedPageName: pageName,
          linkedPageTasks: tasks,
        });
      }
    }

    const candidateNext = json?.paging?.next;
    nextUrl = candidateNext && isSafeMetaGraphNextUrl(candidateNext) ? candidateNext : null;
  }

  return {
    pages: Array.from(pagesMap.values()),
    instagramAccounts: Array.from(igMap.values()),
  };
}

function formatHandle(username: string | null): string | null {
  if (!username) return null;
  const cleaned = username.trim().replace(/^@/, '');
  return cleaned ? `@${cleaned}` : null;
}

export async function saveDiscoveredMetaAccounts(params: {
  userId: string;
  userAccessToken: string;
  userTokenExpiryIso: string;
  grantedScopes: string[];
  pages: DiscoveredFacebookPage[];
  instagramAccounts: DiscoveredInstagramAccount[];
}): Promise<{
  savedPages: number;
  savedInstagramAccounts: number;
  skippedInstagramDueToScope: number;
}> {
  const env = getServerEnv();
  const admin = createAdminSupabaseClient();
  const grantedSet = new Set(params.grantedScopes);
  const { canPublishInstagram: canIg } = hasRequiredMetaPublishingScopes(params.grantedScopes);

  for (const page of params.pages) {
    const { data: account, error: upsertErr } = await admin
      .from('social_accounts')
      .upsert(
        {
          user_id: params.userId,
          platform: 'facebook',
          platform_account_id: page.pageId,
          account_name: page.name,
          username: formatHandle(page.username),
          token_expiry: null,
          permissions: params.grantedScopes,
          capabilities: {
            publish_text: true,
            publish_link: true,
            publish_image: true,
            publish_video: true,
            comments_read:
              grantedSet.has('pages_read_user_content') && grantedSet.has('pages_read_engagement'),
            comments_reply: grantedSet.has('pages_manage_engagement'),
            insights_read: grantedSet.has('read_insights'),
            standard_access_mode: true,
            live_webhooks: false,
            dms_public_followers: false,
          },
          metadata: {
            tasks: page.tasks,
            linked_instagram_id: page.linkedInstagramId,
          },
          connection_status: 'connected',
        },
        { onConflict: 'user_id,platform,platform_account_id' },
      )
      .select('id')
      .single();

    if (upsertErr || !account) {
      throw new Error(`Failed to save Facebook Page: ${upsertErr?.message ?? 'unknown error'}`);
    }

    const encPageToken = encryptToken(page.pageAccessToken, env.TOKEN_ENCRYPTION_KEY);
    const { error: tokErr } = await admin.rpc('upsert_social_account_token', {
      p_social_account_id: account.id,
      p_encrypted_access_token: encPageToken,
      p_encrypted_refresh_token: null,
      p_key_version: 1,
    });
    if (tokErr) {
      throw new Error(`Failed to store Facebook Page token: ${tokErr.message}`);
    }
  }

  const instagramToSave = canIg ? params.instagramAccounts : [];
  for (const ig of instagramToSave) {
    const { data: account, error: upsertErr } = await admin
      .from('social_accounts')
      .upsert(
        {
          user_id: params.userId,
          platform: 'instagram',
          platform_account_id: ig.igUserId,
          account_name: ig.name || ig.username || 'Instagram Account',
          username: formatHandle(ig.username),
          token_expiry: params.userTokenExpiryIso,
          permissions: params.grantedScopes,
          capabilities: {
            publish_image: true,
            publish_reel: true,
            publish_carousel: true,
            comments_read: grantedSet.has('instagram_manage_comments'),
            comments_reply: grantedSet.has('instagram_manage_comments'),
            insights_read: grantedSet.has('instagram_manage_insights'),
            standard_access_mode: true,
            live_webhooks: false,
            dms_public_followers: false,
          },
          metadata: {
            linked_page_id: ig.linkedPageId,
            linked_page_name: ig.linkedPageName,
            tasks: ig.linkedPageTasks,
          },
          connection_status: 'connected',
        },
        { onConflict: 'user_id,platform,platform_account_id' },
      )
      .select('id')
      .single();

    if (upsertErr || !account) {
      throw new Error(`Failed to save Instagram account: ${upsertErr?.message ?? 'unknown error'}`);
    }

    const encUserToken = encryptToken(params.userAccessToken, env.TOKEN_ENCRYPTION_KEY);
    const { error: tokErr } = await admin.rpc('upsert_social_account_token', {
      p_social_account_id: account.id,
      p_encrypted_access_token: encUserToken,
      p_encrypted_refresh_token: null,
      p_key_version: 1,
    });
    if (tokErr) {
      throw new Error(`Failed to store Instagram token: ${tokErr.message}`);
    }
  }

  return {
    savedPages: params.pages.length,
    savedInstagramAccounts: instagramToSave.length,
    skippedInstagramDueToScope: canIg ? 0 : params.instagramAccounts.length,
  };
}

export async function disconnectMetaAccount(
  userId: string,
  accountId: string,
): Promise<{ deleted: true } | { deleted: false; reason: 'not_found' | 'in_use' }> {
  const admin = createAdminSupabaseClient();
  const { data, error } = await admin
    .from('social_accounts')
    .delete()
    .eq('id', accountId)
    .eq('user_id', userId)
    .in('platform', ['facebook', 'instagram'])
    .select('id');

  if (error) {
    if (error.code === '23503') {
      return { deleted: false, reason: 'in_use' };
    }
    if (error.code === '22P02') {
      return { deleted: false, reason: 'not_found' };
    }
    throw new Error(`Failed to disconnect Meta account: ${error.message}`);
  }

  if (!data || data.length === 0) {
    return { deleted: false, reason: 'not_found' };
  }

  return { deleted: true };
}

export function classifyMetaCallbackError(err: unknown): string {
  const msg = err instanceof Error ? err.message : '';
  if (/META_APP_ID|META_APP_SECRET|missing_meta_env/i.test(msg)) return 'missing_meta_env';
  if (/missing.*permission|required.*scope|missing_permissions/i.test(msg)) {
    return 'missing_permissions';
  }
  if (/no.*pages?.*found|no_pages_found/i.test(msg)) return 'no_pages_found';
  if (/token exchange|oauth\/access_token|fb_exchange_token|redirect_uri/i.test(msg)) {
    return 'token_exchange_failed';
  }
  return 'oauth_failed';
}
