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
          errorSource: 'facebook',
          fetchImpl,
        },
      );
      const postId = data.id;
      if (!postId) {
        throw makeSourceError('Facebook video publish did not return video id', 'transient', 'facebook');
      }
      return {
        ok: true,
        postId,
        publishedUrl: `https://www.facebook.com/${pageId}/videos/${postId}`,
      };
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
