import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { getGoogleOAuthEnv, getServerEnv } from '@/lib/env';
import { decryptToken, encryptToken } from '@/lib/security/crypto';
import { createAdminSupabaseClient } from '@/lib/supabase/admin';

export const GOOGLE_DRIVE_FILE_SCOPE = 'https://www.googleapis.com/auth/drive.file';
export const GOOGLE_DRIVE_SCOPES = `${GOOGLE_DRIVE_FILE_SCOPE} openid email profile`;
export const OAUTH_STATE_COOKIE = 'leadway_google_state';

export function hasDriveFileScope(scopeString: string | null | undefined): boolean {
  if (!scopeString) return false;
  return scopeString.split(/\s+/).includes(GOOGLE_DRIVE_FILE_SCOPE);
}

export function getMediaErrorStatus(err: unknown): number {
  const msg = err instanceof Error ? err.message.toLowerCase() : '';
  if (msg.includes('not connected') || msg.includes('reconnect') || msg.includes('revoked')) {
    return 401;
  }
  return 500;
}

const STATE_MAX_AGE_SEC = 600;
const REFRESH_BUFFER_MS = 5 * 60 * 1000;

function constantTimeEquals(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}

export function createOAuthState(
  userId: string,
  secret: string,
  nowSec: number = Math.floor(Date.now() / 1000),
): string {
  const payload = Buffer.from(
    JSON.stringify({ u: userId, t: nowSec, n: randomBytes(12).toString('hex') }),
    'utf8',
  ).toString('base64url');
  const sig = createHmac('sha256', secret).update(payload, 'utf8').digest('base64url');
  return `${payload}.${sig}`;
}

export function verifyOAuthState(
  state: string | null,
  expectedUserId: string,
  secret: string,
  nowSec: number = Math.floor(Date.now() / 1000),
): boolean {
  if (!state || !expectedUserId || !secret) return false;
  const parts = state.split('.');
  if (parts.length !== 2) return false;

  const [payload, sig] = parts;
  const expectedSig = createHmac('sha256', secret).update(payload, 'utf8').digest('base64url');
  if (!constantTimeEquals(expectedSig, sig)) return false;

  try {
    const parsed = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as {
      u?: unknown;
      t?: unknown;
    };
    if (parsed.u !== expectedUserId || typeof parsed.t !== 'number') return false;
    return nowSec >= parsed.t && nowSec - parsed.t <= STATE_MAX_AGE_SEC;
  } catch {
    return false;
  }
}

export function buildGoogleDriveAuthUrl(params: {
  clientId: string;
  redirectUri: string;
  state: string;
}): string {
  const url = new URL('https://accounts.google.com/o/oauth2/v2/auth');
  url.searchParams.set('client_id', params.clientId);
  url.searchParams.set('redirect_uri', params.redirectUri);
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('scope', GOOGLE_DRIVE_SCOPES);
  url.searchParams.set('access_type', 'offline');
  url.searchParams.set('prompt', 'consent');
  url.searchParams.set('include_granted_scopes', 'true');
  url.searchParams.set('state', params.state);
  return url.toString();
}

export interface GoogleTokenResponse {
  access_token: string;
  refresh_token?: string;
  expires_in: number;
  scope?: string;
  token_type?: string;
}

export async function exchangeGoogleAuthCode(
  code: string,
  redirectUri: string,
  clientId: string,
  clientSecret: string,
  fetchImpl: typeof fetch = fetch,
): Promise<GoogleTokenResponse> {
  const body = new URLSearchParams({
    code,
    client_id: clientId,
    client_secret: clientSecret,
    redirect_uri: redirectUri,
    grant_type: 'authorization_code',
  });

  const res = await fetchImpl('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: body.toString(),
  });

  const json = (await res.json()) as Partial<GoogleTokenResponse> & {
    error?: string;
    error_description?: string;
  };
  if (!res.ok || !json.access_token) {
    throw new Error(json.error_description || json.error || `Google token exchange failed (${res.status})`);
  }
  return {
    access_token: json.access_token,
    refresh_token: json.refresh_token,
    expires_in: json.expires_in ?? 3600,
    scope: json.scope,
    token_type: json.token_type,
  };
}

export async function fetchGoogleUserInfo(
  accessToken: string,
  fetchImpl: typeof fetch = fetch,
): Promise<{ sub: string; email: string; name: string }> {
  const res = await fetchImpl('https://openidconnect.googleapis.com/v1/userinfo', {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  if (!res.ok) {
    throw new Error(`Google userinfo request failed (${res.status})`);
  }
  const data = (await res.json()) as { sub?: string; email?: string; name?: string };
  if (!data.sub || !data.email) {
    throw new Error('Google userinfo missing sub or email');
  }
  return {
    sub: data.sub,
    email: data.email,
    name: data.name || data.email,
  };
}

export async function refreshGoogleAccessToken(
  refreshToken: string,
  clientId: string,
  clientSecret: string,
  fetchImpl: typeof fetch = fetch,
): Promise<
  | { ok: true; accessToken: string; expiresInSec: number }
  | { ok: false; revoked: boolean; error: string }
> {
  const body = new URLSearchParams({
    refresh_token: refreshToken,
    client_id: clientId,
    client_secret: clientSecret,
    grant_type: 'refresh_token',
  });

  const res = await fetchImpl('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: body.toString(),
  });

  const json = (await res.json().catch(() => ({}))) as {
    access_token?: string;
    expires_in?: number;
    error?: string;
    error_description?: string;
  };

  if (!res.ok || !json.access_token) {
    return {
      ok: false,
      revoked: json.error === 'invalid_grant',
      error: json.error_description || json.error || `Refresh failed (${res.status})`,
    };
  }

  return {
    ok: true,
    accessToken: json.access_token,
    expiresInSec: json.expires_in ?? 3600,
  };
}

export async function getValidGoogleDriveToken(
  userId: string,
): Promise<{ accountId: string; accessToken: string }> {
  const env = getServerEnv();
  const admin = createAdminSupabaseClient();

  const { data: account, error: accErr } = await admin
    .from('social_accounts')
    .select('id, token_expiry, connection_status')
    .eq('user_id', userId)
    .eq('platform', 'google_drive')
    .order('updated_at', { ascending: false })
    .limit(1)
    .maybeSingle();

  if (accErr || !account) {
    throw new Error('Google Drive is not connected');
  }

  if (account.connection_status === 'revoked') {
    throw new Error('Google Drive reconnect required: token was revoked');
  }

  const { data: tokenRows, error: tokErr } = await admin.rpc('get_social_account_token', {
    p_social_account_id: account.id,
  });

  const row = Array.isArray(tokenRows) ? tokenRows[0] : tokenRows;
  if (tokErr || !row?.encrypted_access_token) {
    throw new Error('Google Drive tokens not found; please reconnect');
  }

  const accessToken = decryptToken(row.encrypted_access_token, env.TOKEN_ENCRYPTION_KEY);
  const expiryMs = account.token_expiry ? Date.parse(account.token_expiry) : 0;

  if (expiryMs > Date.now() + REFRESH_BUFFER_MS && account.connection_status === 'connected') {
    return { accountId: account.id, accessToken };
  }

  if (!row.encrypted_refresh_token) {
    await admin
      .from('social_accounts')
      .update({ connection_status: 'expired' })
      .eq('id', account.id);
    throw new Error('Google Drive access token expired without refresh token; please reconnect');
  }

  const { clientId, clientSecret } = getGoogleOAuthEnv();
  const refreshToken = decryptToken(row.encrypted_refresh_token, env.TOKEN_ENCRYPTION_KEY);
  const refreshed = await refreshGoogleAccessToken(refreshToken, clientId, clientSecret);

  if (!refreshed.ok) {
    await admin
      .from('social_accounts')
      .update({ connection_status: refreshed.revoked ? 'revoked' : 'error' })
      .eq('id', account.id);
    throw new Error(`Google Drive reconnect required: ${refreshed.error}`);
  }

  const newExpiry = new Date(Date.now() + refreshed.expiresInSec * 1000).toISOString();
  const encryptedNewAccess = encryptToken(refreshed.accessToken, env.TOKEN_ENCRYPTION_KEY);

  const { error: tokWriteErr } = await admin.rpc('upsert_social_account_token', {
    p_social_account_id: account.id,
    p_encrypted_access_token: encryptedNewAccess,
    p_encrypted_refresh_token: null,
    p_key_version: 1,
  });
  if (tokWriteErr) {
    throw new Error('Failed to persist refreshed Google Drive token');
  }
  const { error: accWriteErr } = await admin
    .from('social_accounts')
    .update({ token_expiry: newExpiry, connection_status: 'connected' })
    .eq('id', account.id);
  if (accWriteErr) {
    throw new Error('Failed to update Google Drive token expiry');
  }

  return { accountId: account.id, accessToken: refreshed.accessToken };
}
