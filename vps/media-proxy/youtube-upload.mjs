import {
  fetchGoogleAccountTokens,
  refreshGoogleAccountToken,
} from './google-auth.mjs';

function classifyHttpStatus(status) {
  if (status === 401 || status === 403) return 'auth';
  if (status === 429) return 'rate_limit';
  if (status >= 500) return 'transient';
  return 'permanent';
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
    const err = new Error('driveFileId, youtubeAccountId, and title are required');
    err.errorType = 'permanent';
    throw err;
  }
  if (!env.SUPABASE_URL || !env.SUPABASE_SERVICE_ROLE_KEY || !env.TOKEN_ENCRYPTION_KEY) {
    throw new Error('Media proxy Supabase/encryption env not configured');
  }

  const driveCreds = await fetchGoogleAccountTokens(driveAccountId, 'google_drive', env, fetchImpl);
  let driveToken = driveCreds.accessToken;

  const getDriveMeta = (tok) =>
    fetchImpl(
      `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(driveFileId)}?fields=id,name,mimeType,size`,
      { headers: { Authorization: `Bearer ${tok}` } },
    );

  let metaRes = await getDriveMeta(driveToken);
  if (metaRes.status === 401 && driveCreds.refreshToken) {
    driveToken = await refreshGoogleAccountToken(driveCreds.accountId, driveCreds.refreshToken, env, fetchImpl);
    metaRes = await getDriveMeta(driveToken);
  }
  if (!metaRes.ok) {
    const err = new Error(`Google Drive metadata failed (${metaRes.status})`);
    err.errorType = classifyHttpStatus(metaRes.status);
    throw err;
  }

  const meta = await metaRes.json();
  const mimeType = meta.mimeType || 'video/mp4';
  const fileSize = Number.parseInt(String(meta.size || '0'), 10);
  if (!mimeType.startsWith('video/')) {
    const err = new Error(`Unsupported YouTube media MIME type: ${mimeType}`);
    err.errorType = 'permanent';
    throw err;
  }
  if (!Number.isFinite(fileSize) || fileSize <= 0) {
    const err = new Error('Google Drive video file size is zero or unavailable');
    err.errorType = 'permanent';
    throw err;
  }

  const ytCreds = await fetchGoogleAccountTokens(youtubeAccountId, 'youtube', env, fetchImpl);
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
    ytToken = await refreshGoogleAccountToken(ytCreds.accountId, ytCreds.refreshToken, env, fetchImpl);
    initRes = await initYouTubeSession(ytToken);
  }
  if (!initRes.ok) {
    const errText = await initRes.text().catch(() => '');
    const err = new Error(`YouTube resumable upload init failed (${initRes.status}): ${errText.slice(0, 200)}`);
    err.errorType = classifyHttpStatus(initRes.status);
    throw err;
  }

  const uploadUrl = initRes.headers.get('location');
  if (!uploadUrl) {
    throw new Error('YouTube did not return resumable upload Location header');
  }

  const driveStreamRes = await fetchImpl(
    `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(driveFileId)}?alt=media`,
    { headers: { Authorization: `Bearer ${driveToken}` } },
  );
  if (!driveStreamRes.ok || !driveStreamRes.body) {
    const err = new Error(`Google Drive video stream failed (${driveStreamRes.status})`);
    err.errorType = classifyHttpStatus(driveStreamRes.status);
    throw err;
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
    const err = new Error(
      `YouTube video upload failed (${putRes.status}): ${putJson?.error?.message || 'unknown'}`,
    );
    err.errorType = classifyHttpStatus(putRes.status);
    throw err;
  }

  return {
    ok: true,
    videoId: putJson.id,
    publishedUrl: `https://youtu.be/${putJson.id}`,
  };
}
