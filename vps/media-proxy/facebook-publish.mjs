import {
  buildTemporaryMediaUrl,
  callMetaGraph,
  fetchDriveFileMeta,
  fetchMetaAccountCredentials,
  getMetaGraphVersion,
  makeSourceError,
} from './meta-auth.mjs';
import { revokeProxyToken } from './verify.mjs';

export async function publishToFacebookPage({
  facebookAccountId,
  driveAccountId,
  caption = '',
  title = '',
  linkUrl = '',
  driveFileId = null,
  env = process.env,
  fetchImpl = fetch,
  pollIntervalMs = 3000,
  maxPollAttempts = 40,
  deadlineMs = 150000,
}) {
  const cleanCaption = String(caption || '').trim();
  const cleanTitle = String(title || '').trim();
  const cleanLink = String(linkUrl || '').trim();

  if (!facebookAccountId) {
    throw makeSourceError('facebookAccountId is required', 'permanent', 'validation');
  }
  if (!cleanCaption && !cleanLink && !driveFileId) {
    throw makeSourceError(
      'Facebook post requires at least caption, linkUrl, or driveFileId',
      'permanent',
      'validation',
    );
  }

  const { platformAccountId: pageId, accessToken: pageToken } =
    await fetchMetaAccountCredentials(facebookAccountId, 'facebook', env, fetchImpl);
  const graphVersion = getMetaGraphVersion(env);
  const encodedPageId = encodeURIComponent(pageId);
  const issuedTokens = [];

  try {
    if (!driveFileId) {
      const data = await callMetaGraph(
        `https://graph.facebook.com/${graphVersion}/${encodedPageId}/feed`,
        {
          method: 'POST',
          token: pageToken,
          body: {
            ...(cleanCaption ? { message: cleanCaption } : {}),
            ...(cleanLink ? { link: cleanLink } : {}),
          },
          errorSource: 'facebook',
          fetchImpl,
        },
      );
      if (!data?.id) {
        throw makeSourceError('Facebook feed publish did not return post id', 'transient', 'facebook');
      }
      return {
        ok: true,
        postId: data.id,
        publishedUrl: `https://www.facebook.com/${data.id}`,
      };
    }

    const meta = await fetchDriveFileMeta(driveFileId, driveAccountId, env, fetchImpl);

    if (meta.mimeType.startsWith('image/')) {
      const signed = buildTemporaryMediaUrl({ driveFileId, driveAccountId, env });
      issuedTokens.push(signed);

      const data = await callMetaGraph(
        `https://graph.facebook.com/${graphVersion}/${encodedPageId}/photos`,
        {
          method: 'POST',
          token: pageToken,
          body: {
            url: signed.url,
            ...(cleanCaption ? { message: cleanCaption } : {}),
            published: true,
          },
          errorSource: 'facebook',
          fetchImpl,
        },
      );
      const postId = data.post_id || data.id;
      if (!postId) {
        throw makeSourceError('Facebook photo publish did not return post id', 'transient', 'facebook');
      }
      return {
        ok: true,
        postId,
        publishedUrl: `https://www.facebook.com/${postId}`,
      };
    }

    if (meta.mimeType.startsWith('video/')) {
      const signed = buildTemporaryMediaUrl({ driveFileId, driveAccountId, env });
      issuedTokens.push(signed);

      const data = await callMetaGraph(
        `https://graph-video.facebook.com/${graphVersion}/${encodedPageId}/videos`,
        {
          method: 'POST',
          token: pageToken,
          body: {
            file_url: signed.url,
            ...(cleanCaption ? { description: cleanCaption } : {}),
            ...(cleanTitle ? { title: cleanTitle } : {}),
          },
          formUrlEncoded: true,
          errorSource: 'facebook',
          fetchImpl,
        },
      );
      const postId = data.id;
      if (!postId) {
        throw makeSourceError('Facebook video publish did not return video id', 'transient', 'facebook');
      }

      // Meta fetches file_url asynchronously in uploading_phase; keep signed URL alive until download finishes.
      const deadlineAt = Date.now() + Math.max(1000, deadlineMs);
      let lastUploadStatus = 'unknown';
      for (let attempt = 0; attempt < maxPollAttempts; attempt += 1) {
        const statusRes = await callMetaGraph(
          `https://graph.facebook.com/${graphVersion}/${encodeURIComponent(postId)}?fields=status`,
          { method: 'GET', token: pageToken, errorSource: 'facebook', fetchImpl },
        );
        const upPhase = statusRes?.status?.uploading_phase?.status;
        const videoStatus = statusRes?.status?.video_status;
        if (typeof upPhase === 'string') lastUploadStatus = upPhase;

        if (upPhase === 'complete' || videoStatus === 'ready') {
          return {
            ok: true,
            postId,
            publishedUrl: `https://www.facebook.com/${pageId}/videos/${postId}`,
          };
        }
        if (upPhase === 'error' || upPhase === 'failed' || videoStatus === 'error') {
          const errDetail =
            statusRes?.status?.uploading_phase?.errors?.[0]?.message || lastUploadStatus;
          throw makeSourceError(
            `Facebook video file_url upload failed: ${errDetail}`,
            'permanent',
            'facebook',
          );
        }
        if (attempt + 1 >= maxPollAttempts || Date.now() >= deadlineAt) {
          break;
        }
        if (pollIntervalMs > 0) {
          const remaining = Math.max(0, deadlineAt - Date.now());
          await new Promise((resolve) => setTimeout(resolve, Math.min(pollIntervalMs, remaining)));
        }
      }

      throw makeSourceError(
        `Facebook video ${postId} timed out during uploading_phase (last status: ${lastUploadStatus})`,
        'transient',
        'facebook',
      );
    }

    throw makeSourceError(
      `Unsupported Facebook media MIME type: ${meta.mimeType}`,
      'permanent',
      'validation',
    );
  } finally {
    for (const t of issuedTokens) {
      revokeProxyToken(t.jti, t.exp);
    }
  }
}
