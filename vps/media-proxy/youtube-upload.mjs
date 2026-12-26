import {
  fetchGoogleAccountTokens,
  refreshGoogleAccountToken,
} from './google-auth.mjs';

const QUOTA_REASONS = new Set(['quotaExceeded', 'dailyLimitExceeded', 'userRateLimitExceeded', 'rateLimitExceeded']);

function classifyGoogleError(status, parsedBody) {
  const reasons = (parsedBody?.error?.errors ?? []).map((e) => e?.reason).filter(Boolean);
  if (reasons.some((r) => QUOTA_REASONS.has(r))) return 'quota';
  if (status === 401 || status === 403) return 'auth';
  if (status === 429) return 'rate_limit';
  if (status >= 500) return 'transient';
  return 'permanent';
}

function makeSourceError(message, errorType, errorSource) {
  const err = new Error(message);
  err.errorType = errorType;
  err.errorSource = errorSource;
  return err;
}

export async function uploadDriveVideoToYouTube({
  driveFileId,
  driveAccountId,
  youtubeAccountId,
  title,
  description = '',
  tags = [],
  categoryId = '22',
  privacyStatus = 'private',
  env = process.env,
  fetchImpl = fetch,
}) {
  if (!driveFileId || !youtubeAccountId || !title) {
    throw makeSourceError('driveFileId, youtubeAccountId, and title are required', 'permanent', 'validation');
  }
  if (!env.SUPABASE_URL || !env.SUPABASE_SERVICE_ROLE_KEY || !env.TOKEN_ENCRYPTION_KEY) {
    throw makeSourceError('Media proxy Supabase/encryption env not configured', 'transient', 'proxy');
  }

  let driveCreds;
  try {
    driveCreds = await fetchGoogleAccountTokens(driveAccountId, 'google_drive', env, fetchImpl);
  } catch (err) {
    throw makeSourceError(err instanceof Error ? err.message : 'Drive token lookup failed', 'auth', 'google_drive');
  }
  let driveToken = driveCreds.accessToken;

  const getDriveMeta = (tok) =>
    fetchImpl(
      `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(driveFileId)}?fields=id,name,mimeType,size`,
      { headers: { Authorization: `Bearer ${tok}` } },
    );

  let metaRes = await getDriveMeta(driveToken);
  if (metaRes.status === 401 && driveCreds.refreshToken) {
    try {
      driveToken = await refreshGoogleAccountToken(driveCreds.accountId, driveCreds.refreshToken, env, fetchImpl);
    } catch (err) {
      throw makeSourceError(
        err instanceof Error ? err.message : 'Drive token refresh failed',
        err?.errorType || 'auth',
        'google_drive',
      );
    }
    metaRes = await getDriveMeta(driveToken);
  }
  if (!metaRes.ok) {
    const errBody = await metaRes.json().catch(() => null);
    throw makeSourceError(
      `Google Drive metadata failed (${metaRes.status})`,
      classifyGoogleError(metaRes.status, errBody),
      'google_drive',
    );
  }

  const meta = await metaRes.json();
  const mimeType = meta.mimeType || 'video/mp4';
  const fileSize = Number.parseInt(String(meta.size || '0'), 10);
  if (!mimeType.startsWith('video/')) {
    throw makeSourceError(`Unsupported YouTube media MIME type: ${mimeType}`, 'permanent', 'validation');
  }
  if (!Number.isFinite(fileSize) || fileSize <= 0) {
    throw makeSourceError('Google Drive video file size is zero or unavailable', 'permanent', 'google_drive');
  }

  let ytCreds;
  try {
    ytCreds = await fetchGoogleAccountTokens(youtubeAccountId, 'youtube', env, fetchImpl);
  } catch (err) {
    throw makeSourceError(err instanceof Error ? err.message : 'YouTube token lookup failed', 'auth', 'youtube');
  }
  let ytToken = ytCreds.accessToken;

  const snippet = {
    title: String(title).slice(0, 100),
    description: String(description || ''),
    categoryId: String(categoryId || '22'),
  };
  if (Array.isArray(tags) && tags.length > 0) {
    snippet.tags = tags.map((t) => String(t)).filter(Boolean);
  }

  const safePrivacy = ['public', 'unlisted', 'private'].includes(privacyStatus)
    ? privacyStatus
    : 'private';

  const initYouTubeSession = (tok) =>
    fetchImpl(
      'https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status',
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${tok}`,
          'Content-Type': 'application/json; charset=UTF-8',
          'X-Upload-Content-Type': mimeType,
          'X-Upload-Content-Length': String(fileSize),
        },
        body: JSON.stringify({
          snippet,
          status: { privacyStatus: safePrivacy },
        }),
      },
    );

  let initRes = await initYouTubeSession(ytToken);
  if (initRes.status === 401 && ytCreds.refreshToken) {
    try {
      ytToken = await refreshGoogleAccountToken(ytCreds.accountId, ytCreds.refreshToken, env, fetchImpl);
    } catch (err) {
      throw makeSourceError(
        err instanceof Error ? err.message : 'YouTube token refresh failed',
        err?.errorType || 'auth',
        'youtube',
      );
    }
    initRes = await initYouTubeSession(ytToken);
  }
  if (!initRes.ok) {
    const rawErr = await initRes.text().catch(() => '');
    let parsedErr = null;
    try {
      parsedErr = JSON.parse(rawErr);
    } catch {
      parsedErr = null;
    }
    throw makeSourceError(
      `YouTube resumable upload init failed (${initRes.status}): ${parsedErr?.error?.message || rawErr.slice(0, 200)}`,
      classifyGoogleError(initRes.status, parsedErr),
      'youtube',
    );
  }

  const uploadUrl = initRes.headers.get('location');
  if (!uploadUrl) {
    throw makeSourceError('YouTube did not return resumable upload Location header', 'transient', 'youtube');
  }

  const driveStreamRes = await fetchImpl(
    `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(driveFileId)}?alt=media`,
    { headers: { Authorization: `Bearer ${driveToken}` } },
  );
  if (!driveStreamRes.ok || !driveStreamRes.body) {
    const errBody = await driveStreamRes.json().catch(() => null);
    throw makeSourceError(
      `Google Drive video stream failed (${driveStreamRes.status})`,
      classifyGoogleError(driveStreamRes.status, errBody),
      'google_drive',
    );
  }

  // Zero-buffer streaming pipe: Google Drive ReadableStream -> YouTube resumable Location PUT
  const putRes = await fetchImpl(uploadUrl, {
    method: 'PUT',
    headers: {
      'Content-Type': mimeType,
      'Content-Length': String(fileSize),
    },
    body: driveStreamRes.body,
    duplex: 'half',
  });

  const putJson = await putRes.json().catch(() => ({}));
  if (!putRes.ok || !putJson.id) {
    throw makeSourceError(
      `YouTube video upload failed (${putRes.status}): ${putJson?.error?.message || 'unknown'}`,
      classifyGoogleError(putRes.status, putJson),
      'youtube',
    );
  }

  return {
    ok: true,
    videoId: putJson.id,
    publishedUrl: `https://youtu.be/${putJson.id}`,
  };
}
