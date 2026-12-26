import {
  decryptToken,
  fetchGoogleAccountTokens,
  refreshGoogleAccountToken,
  supabaseRpc,
} from './google-auth.mjs';
import { signProxyToken } from './verify.mjs';

export const DEFAULT_META_GRAPH_VERSION = 'v25.0';

const META_RATE_LIMIT_CODES = new Set([4, 17, 32, 613, 80004]);

export function getMetaGraphVersion(env = process.env) {
  return /^v\d+\.\d+$/.test(env.META_GRAPH_API_VERSION || '')
    ? env.META_GRAPH_API_VERSION
    : DEFAULT_META_GRAPH_VERSION;
}

export function classifyMetaError(httpStatus, parsedBody) {
  const code = parsedBody?.error?.code;
  if (code === 190 || httpStatus === 401) return 'auth';
  if (META_RATE_LIMIT_CODES.has(code) || httpStatus === 429) return 'rate_limit';
  if (httpStatus >= 500 || parsedBody?.error?.is_transient === true) return 'transient';
  return 'permanent';
}

export function makeSourceError(message, errorType, errorSource) {
  const err = new Error(message);
  err.errorType = errorType;
  err.errorSource = errorSource;
  return err;
}

export function scrubLogText(input) {
  return String(input ?? '')
    .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [REDACTED]')
    .replace(/\bEAA[A-Za-z0-9_-]{20,}\b/g, '[REDACTED_META_TOKEN]')
    .replace(
      /([?&](?:access_token|refresh_token|fb_exchange_token|client_secret|api_key|apikey|token|secret|key|code)=)[^&\s]+/gi,
      '$1[REDACTED]',
    );
}

export async function callMetaGraph(
  url,
  { method = 'GET', token, body, formUrlEncoded = false, errorSource, fetchImpl = fetch, timeoutMs = 30000 },
) {
  const headers = { Authorization: `Bearer ${token}` };
  const init = { method, headers };
  if (fetchImpl === fetch && timeoutMs > 0 && typeof AbortSignal?.timeout === 'function') {
    init.signal = AbortSignal.timeout(timeoutMs);
  }
  if (body !== undefined) {
    if (formUrlEncoded) {
      headers['content-type'] = 'application/x-www-form-urlencoded';
      const params = new URLSearchParams();
      for (const [k, v] of Object.entries(body)) {
        if (v !== undefined && v !== null) params.set(k, String(v));
      }
      init.body = params.toString();
    } else {
      headers['content-type'] = 'application/json';
      init.body = JSON.stringify(body);
    }
  }

  const res = await fetchImpl(url, init);
  const raw = await res.text().catch(() => '');
  let parsed = null;
  try {
    parsed = raw ? JSON.parse(raw) : null;
  } catch {
    parsed = null;
  }

  if (!res.ok || parsed?.error) {
    const detail = scrubLogText(parsed?.error?.message || raw.slice(0, 200) || 'unknown');
    throw makeSourceError(
      `Meta Graph API error (${res.status}): ${detail}`,
      classifyMetaError(res.status, parsed),
      errorSource,
    );
  }

  return parsed ?? {};
}

export async function fetchMetaAccountCredentials(
  socialAccountId,
  expectedPlatform,
  env = process.env,
  fetchImpl = fetch,
) {
  if (!env.SUPABASE_URL || !env.SUPABASE_SERVICE_ROLE_KEY || !env.TOKEN_ENCRYPTION_KEY) {
    throw makeSourceError('Media proxy Supabase/encryption env not configured', 'transient', 'proxy');
  }
  if (!socialAccountId) {
    throw makeSourceError(`Connected ${expectedPlatform} account not found`, 'auth', expectedPlatform);
  }

  const supabaseUrl = env.SUPABASE_URL.replace(/\/+$/, '');
  const accountRes = await fetchImpl(
    `${supabaseUrl}/rest/v1/social_accounts?id=eq.${encodeURIComponent(socialAccountId)}&platform=eq.${encodeURIComponent(expectedPlatform)}&select=id,platform,platform_account_id,account_name,connection_status&limit=1`,
    {
      headers: {
        apikey: env.SUPABASE_SERVICE_ROLE_KEY,
        Authorization: `Bearer ${env.SUPABASE_SERVICE_ROLE_KEY}`,
      },
    },
  );
  if (!accountRes.ok) {
    throw makeSourceError(
      `Supabase social_accounts lookup failed (${accountRes.status})`,
      accountRes.status >= 500 ? 'transient' : 'auth',
      'proxy',
    );
  }

  const rows = await accountRes.json().catch(() => []);
  const account = Array.isArray(rows) ? rows[0] : null;
  if (!account?.id || !account?.platform_account_id) {
    throw makeSourceError(`Connected ${expectedPlatform} account not found`, 'auth', expectedPlatform);
  }

  let tokenRows;
  try {
    tokenRows = await supabaseRpc(
      env,
      'get_social_account_token',
      { p_social_account_id: account.id },
      fetchImpl,
    );
  } catch (err) {
    throw makeSourceError(
      err instanceof Error ? err.message : `${expectedPlatform} token lookup failed`,
      'transient',
      'proxy',
    );
  }

  const tokenRow = Array.isArray(tokenRows) ? tokenRows[0] : tokenRows;
  if (!tokenRow?.encrypted_access_token) {
    throw makeSourceError(`${expectedPlatform} access token not found`, 'auth', expectedPlatform);
  }

  const accessToken = decryptToken(tokenRow.encrypted_access_token, env.TOKEN_ENCRYPTION_KEY);
  return {
    accountId: account.id,
    platformAccountId: account.platform_account_id,
    accountName: account.account_name,
    accessToken,
  };
}

export function buildTemporaryMediaUrl({
  driveFileId,
  driveAccountId,
  env = process.env,
  ttlSeconds = 1800,
}) {
  const rawBase = String(env.MEDIA_PROXY_PUBLIC_URL || env.MEDIA_PROXY_BASE_URL || '').trim();
  if (!rawBase || !env.MEDIA_PROXY_SECRET) {
    throw makeSourceError(
      'MEDIA_PROXY_PUBLIC_URL and MEDIA_PROXY_SECRET must be configured',
      'transient',
      'proxy',
    );
  }

  const origin = rawBase.replace(/\/+$/, '').replace(/\/media$/, '');
  const { token, jti, exp } = signProxyToken({
    fileId: driveFileId,
    purpose: 'ig_publish',
    secret: env.MEDIA_PROXY_SECRET,
    ttlSeconds,
    accountId: driveAccountId,
  });

  return {
    url: `${origin}/media/stream?fileId=${encodeURIComponent(driveFileId)}&token=${encodeURIComponent(token)}`,
    jti,
    exp,
  };
}

function classifyDriveStatus(status) {
  if (status === 401 || status === 403) return 'auth';
  if (status === 429) return 'rate_limit';
  if (status >= 500) return 'transient';
  return 'permanent';
}

export async function fetchDriveFileMeta(
  driveFileId,
  driveAccountId,
  env = process.env,
  fetchImpl = fetch,
) {
  if (!env.SUPABASE_URL || !env.SUPABASE_SERVICE_ROLE_KEY || !env.TOKEN_ENCRYPTION_KEY) {
    throw makeSourceError('Media proxy Supabase/encryption env not configured', 'transient', 'proxy');
  }

  let driveCreds;
  try {
    driveCreds = await fetchGoogleAccountTokens(driveAccountId, 'google_drive', env, fetchImpl);
  } catch (err) {
    throw makeSourceError(
      err instanceof Error ? err.message : 'Drive token lookup failed',
      'auth',
      'google_drive',
    );
  }

  let driveToken = driveCreds.accessToken;
  const getMeta = (tok) =>
    fetchImpl(
      `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(driveFileId)}?fields=id,name,mimeType,size`,
      { headers: { Authorization: `Bearer ${tok}` } },
    );

  let metaRes = await getMeta(driveToken);
  if (metaRes.status === 401 && driveCreds.refreshToken) {
    try {
      driveToken = await refreshGoogleAccountToken(
        driveCreds.accountId,
        driveCreds.refreshToken,
        env,
        fetchImpl,
      );
    } catch (err) {
      throw makeSourceError(
        err instanceof Error ? err.message : 'Drive token refresh failed',
        err?.errorType || 'auth',
        'google_drive',
      );
    }
    metaRes = await getMeta(driveToken);
  }

  if (!metaRes.ok) {
    throw makeSourceError(
      `Google Drive metadata failed (${metaRes.status})`,
      classifyDriveStatus(metaRes.status),
      'google_drive',
    );
  }

  const meta = await metaRes.json();
  return {
    id: meta.id || driveFileId,
    name: meta.name || driveFileId,
    mimeType: meta.mimeType || 'application/octet-stream',
    size: Number.parseInt(String(meta.size || '0'), 10) || 0,
  };
}
