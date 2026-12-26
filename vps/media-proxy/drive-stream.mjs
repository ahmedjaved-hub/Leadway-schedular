import { Readable } from 'node:stream';
import {
  fetchGoogleAccountTokens,
  refreshGoogleAccountToken,
} from './google-auth.mjs';

export async function streamDriveFileFromSupabase({
  fileId,
  accountId,
  purpose,
  fileName,
  rangeHeader,
  env = process.env,
  fetchImpl = fetch,
}) {
  if (!env.SUPABASE_URL || !env.SUPABASE_SERVICE_ROLE_KEY || !env.TOKEN_ENCRYPTION_KEY) {
    throw new Error('Media proxy Supabase/encryption env not configured');
  }

  const creds = await fetchGoogleAccountTokens(accountId, 'google_drive', env, fetchImpl);
  let accessToken = creds.accessToken;

  const requestMedia = (token) => {
    const headers = { Authorization: `Bearer ${token}` };
    if (rangeHeader) headers.Range = rangeHeader;
    return fetchImpl(
      `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?alt=media`,
      { headers },
    );
  };

  let upstream = await requestMedia(accessToken);
  if (upstream.status === 401 && creds.refreshToken) {
    await upstream.body?.cancel?.().catch(() => {});
    accessToken = await refreshGoogleAccountToken(creds.accountId, creds.refreshToken, env, fetchImpl);
    upstream = await requestMedia(accessToken);
  }

  if (!upstream.ok || !upstream.body) {
    throw new Error(`Google Drive media fetch failed (${upstream.status})`);
  }

  const contentLengthRaw = upstream.headers.get('content-length');
  return {
    status: upstream.status,
    contentType: upstream.headers.get('content-type') || 'application/octet-stream',
    contentLength: contentLengthRaw ? Number.parseInt(contentLengthRaw, 10) : null,
    contentRange: upstream.headers.get('content-range'),
    fileName: fileName || `${fileId}`,
    purpose,
    stream: Readable.fromWeb(upstream.body),
  };
}
