import {
  buildTemporaryMediaUrl,
  callMetaGraph,
  fetchDriveFileMeta,
  fetchMetaAccountCredentials,
  getMetaGraphVersion,
  makeSourceError,
} from './meta-auth.mjs';
import { revokeProxyToken } from './verify.mjs';

const MAX_IG_CAPTION_LEN = 2200;
const MAX_IG_IMAGE_BYTES = 8 * 1024 * 1024;
const ALLOWED_IG_VIDEO_MIMES = new Set(['video/mp4', 'video/quicktime']);

export async function publishToInstagram({
  instagramAccountId,
  driveAccountId,
  mediaKind = 'image',
  caption = '',
  hashtags = '',
  driveFileId = null,
  carouselDriveFileIds = [],
  env = process.env,
  fetchImpl = fetch,
  pollIntervalMs = 4000,
  maxPollAttempts = 30,
  deadlineMs = 210000,
}) {
  if (!instagramAccountId) {
    throw makeSourceError('instagramAccountId is required', 'permanent', 'validation');
  }
  if (!['image', 'reel', 'carousel'].includes(mediaKind)) {
    throw makeSourceError(`Unsupported Instagram mediaKind: ${mediaKind}`, 'permanent', 'validation');
  }

  const fullCaption = [String(caption || '').trim(), String(hashtags || '').trim()]
    .filter(Boolean)
    .join('\n\n');
  if (fullCaption.length > MAX_IG_CAPTION_LEN) {
    throw makeSourceError(
      `Instagram caption exceeds ${MAX_IG_CAPTION_LEN} characters`,
      'permanent',
      'validation',
    );
  }

  if ((mediaKind === 'image' || mediaKind === 'reel') && !driveFileId) {
    throw makeSourceError(
      `driveFileId is required for Instagram ${mediaKind}`,
      'permanent',
      'validation',
    );
  }
  if (
    mediaKind === 'carousel' &&
    (!Array.isArray(carouselDriveFileIds) ||
      carouselDriveFileIds.length < 2 ||
      carouselDriveFileIds.length > 10)
  ) {
    throw makeSourceError(
      'Instagram carousel requires 2 to 10 Drive files',
      'permanent',
      'validation',
    );
  }

  const { platformAccountId: igUserId, accessToken: userToken } =
    await fetchMetaAccountCredentials(instagramAccountId, 'instagram', env, fetchImpl);
  const graphVersion = getMetaGraphVersion(env);
  const graphBase = `https://graph.facebook.com/${graphVersion}`;
  const encodedIgId = encodeURIComponent(igUserId);
  const issuedTokens = [];
  const deadlineAt = Date.now() + Math.max(1000, deadlineMs);

  async function pollContainerReady(containerId) {
    let lastStatus = 'unknown';
    for (let attempt = 0; attempt < maxPollAttempts; attempt += 1) {
      const statusData = await callMetaGraph(
        `${graphBase}/${encodeURIComponent(containerId)}?fields=status_code,status`,
        { method: 'GET', token: userToken, errorSource: 'instagram', fetchImpl },
      );
      const statusCode = statusData?.status_code;
      if (typeof statusCode === 'string') lastStatus = statusCode;
      if (statusCode === 'FINISHED' || statusCode === 'PUBLISHED') {
        return;
      }
      if (statusCode === 'ERROR' || statusCode === 'EXPIRED') {
        throw makeSourceError(
          `Instagram media container ${statusCode}: ${statusData?.status || 'processing failed'}`,
          'permanent',
          'instagram',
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
      `Instagram media container ${containerId} timed out waiting to finish processing (last status_code: ${lastStatus})`,
      'transient',
      'instagram',
    );
  }

  try {
    let containerId;

    if (mediaKind === 'image') {
      const meta = await fetchDriveFileMeta(driveFileId, driveAccountId, env, fetchImpl);
      if (meta.mimeType !== 'image/jpeg') {
        throw makeSourceError(
          `Instagram image posts only support JPEG (image/jpeg), received ${meta.mimeType}`,
          'permanent',
          'validation',
        );
      }
      if (meta.size <= 0) {
        throw makeSourceError('Google Drive image file size is zero or unavailable', 'permanent', 'google_drive');
      }
      if (meta.size > MAX_IG_IMAGE_BYTES) {
        throw makeSourceError(
          `Instagram JPEG exceeds 8 MB limit (${meta.size} bytes)`,
          'permanent',
          'validation',
        );
      }

      const signed = buildTemporaryMediaUrl({ driveFileId, driveAccountId, env });
      issuedTokens.push(signed);

      const container = await callMetaGraph(`${graphBase}/${encodedIgId}/media`, {
        method: 'POST',
        token: userToken,
        body: {
          image_url: signed.url,
          ...(fullCaption ? { caption: fullCaption } : {}),
        },
        errorSource: 'instagram',
        fetchImpl,
      });
      if (!container?.id) {
        throw makeSourceError('Instagram container creation did not return id', 'transient', 'instagram');
      }
      containerId = container.id;
      await pollContainerReady(containerId);
    } else if (mediaKind === 'reel') {
      const meta = await fetchDriveFileMeta(driveFileId, driveAccountId, env, fetchImpl);
      if (!ALLOWED_IG_VIDEO_MIMES.has(meta.mimeType)) {
        throw makeSourceError(
          `Instagram Reels require video/mp4 or video/quicktime, received ${meta.mimeType}`,
          'permanent',
          'validation',
        );
      }
      if (meta.size <= 0) {
        throw makeSourceError('Google Drive video file size is zero or unavailable', 'permanent', 'google_drive');
      }

      const signed = buildTemporaryMediaUrl({ driveFileId, driveAccountId, env });
      issuedTokens.push(signed);

      const container = await callMetaGraph(`${graphBase}/${encodedIgId}/media`, {
        method: 'POST',
        token: userToken,
        body: {
          media_type: 'REELS',
          video_url: signed.url,
          ...(fullCaption ? { caption: fullCaption } : {}),
        },
        errorSource: 'instagram',
        fetchImpl,
      });
      if (!container?.id) {
        throw makeSourceError('Instagram Reel container creation did not return id', 'transient', 'instagram');
      }
      containerId = container.id;
      await pollContainerReady(containerId);
    } else {
      // Create and poll carousel child containers concurrently while preserving exact order.
      const childIds = await Promise.all(
        carouselDriveFileIds.map(async (itemFileId) => {
          const meta = await fetchDriveFileMeta(itemFileId, driveAccountId, env, fetchImpl);
          const isJpeg = meta.mimeType === 'image/jpeg';
          const isVideo = ALLOWED_IG_VIDEO_MIMES.has(meta.mimeType);
          if (!isJpeg && !isVideo) {
            throw makeSourceError(
              `Instagram carousel items must be JPEG or MP4/MOV, received ${meta.mimeType}`,
              'permanent',
              'validation',
            );
          }
          if (meta.size <= 0) {
            throw makeSourceError('Google Drive carousel media file size is zero or unavailable', 'permanent', 'google_drive');
          }
          if (isJpeg && meta.size > MAX_IG_IMAGE_BYTES) {
            throw makeSourceError(
              `Instagram carousel JPEG exceeds 8 MB limit (${meta.size} bytes)`,
              'permanent',
              'validation',
            );
          }

          const signed = buildTemporaryMediaUrl({ driveFileId: itemFileId, driveAccountId, env });
          issuedTokens.push(signed);

          const child = await callMetaGraph(`${graphBase}/${encodedIgId}/media`, {
            method: 'POST',
            token: userToken,
            body: isVideo
              ? { is_carousel_item: true, media_type: 'VIDEO', video_url: signed.url }
              : { is_carousel_item: true, image_url: signed.url },
            errorSource: 'instagram',
            fetchImpl,
          });
          if (!child?.id) {
            throw makeSourceError('Instagram carousel child creation did not return id', 'transient', 'instagram');
          }
          await pollContainerReady(child.id);
          return child.id;
        }),
      );

      const parent = await callMetaGraph(`${graphBase}/${encodedIgId}/media`, {
        method: 'POST',
        token: userToken,
        body: {
          media_type: 'CAROUSEL',
          children: childIds.join(','),
          ...(fullCaption ? { caption: fullCaption } : {}),
        },
        errorSource: 'instagram',
        fetchImpl,
      });
      if (!parent?.id) {
        throw makeSourceError('Instagram carousel parent creation did not return id', 'transient', 'instagram');
      }
      containerId = parent.id;
      await pollContainerReady(containerId);
    }

    const published = await callMetaGraph(`${graphBase}/${encodedIgId}/media_publish`, {
      method: 'POST',
      token: userToken,
      body: { creation_id: containerId },
      errorSource: 'instagram',
      fetchImpl,
    });
    const mediaId = published?.id;
    if (!mediaId) {
      throw makeSourceError('Instagram media_publish did not return media id', 'transient', 'instagram');
    }

    let publishedUrl = 'https://www.instagram.com/';
    try {
      const perm = await callMetaGraph(
        `${graphBase}/${encodeURIComponent(mediaId)}?fields=permalink`,
        { method: 'GET', token: userToken, errorSource: 'instagram', fetchImpl },
      );
      if (perm?.permalink) publishedUrl = perm.permalink;
    } catch {
      // Best-effort permalink lookup; media is already published.
    }

    return { ok: true, mediaId, publishedUrl };
  } finally {
    for (const t of issuedTokens) {
      revokeProxyToken(t.jti, t.exp);
    }
  }
}
