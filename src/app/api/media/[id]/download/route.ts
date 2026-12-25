import { NextResponse } from 'next/server';
import { requireOwnerSession } from '@/lib/auth/owner-guard';
import { getServerEnv } from '@/lib/env';
import { getMediaErrorStatus, getValidGoogleDriveToken } from '@/lib/google/oauth';
import { getDriveFileMetadata, resolveDriveFileId, shouldUseMediaProxy } from '@/lib/google/drive';
import { mintMediaProxyToken } from '@/lib/security/hmac';
import { redactSensitive } from '@/lib/security/redaction';

const PROXY_TOKEN_TTL_SEC = 300;

export async function GET(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  try {
    const session = await requireOwnerSession();
    if (!session.ok) {
      return NextResponse.json({ error: session.error }, { status: session.status });
    }

    const { id } = await context.params;
    const driveFileId = await resolveDriveFileId(session.user.id, id);
    const url = new URL(request.url);
    const mode = url.searchParams.get('mode') === 'preview' ? 'preview' : 'download';
    const format = url.searchParams.get('format');

    const { accountId, accessToken } = await getValidGoogleDriveToken(session.user.id);
    const meta = await getDriveFileMetadata(accessToken, driveFileId);

    if (shouldUseMediaProxy(meta.size, mode, meta.mimeType)) {
      const env = getServerEnv();
      const exp = Math.floor(Date.now() / 1000) + PROXY_TOKEN_TTL_SEC;
      const token = mintMediaProxyToken(
        {
          fileId: driveFileId,
          accountId,
          purpose: mode,
          ...(mode === 'download' ? { fileName: meta.name } : {}),
          exp,
        },
        env.MEDIA_PROXY_SECRET,
      );
      const streamUrl = `${env.MEDIA_PROXY_BASE_URL}/stream?fileId=${encodeURIComponent(driveFileId)}&token=${encodeURIComponent(token)}`;
      if (format === 'json') {
        return NextResponse.json({ url: streamUrl, proxied: true });
      }
      return NextResponse.redirect(streamUrl, 302);
    }

    if (format === 'json') {
      return NextResponse.json({
        url: `/api/media/${encodeURIComponent(driveFileId)}/download?mode=${mode}`,
        proxied: false,
      });
    }

    const driveRes = await fetch(
      `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(driveFileId)}?alt=media`,
      { headers: { Authorization: `Bearer ${accessToken}` } },
    );

    if (!driveRes.ok || !driveRes.body) {
      return NextResponse.json({ error: `Drive download failed (${driveRes.status})` }, { status: 502 });
    }

    const safeFileName = meta.name.replace(/["\\\r\n]/g, '_');
    const headers = new Headers({
      'content-type': meta.mimeType || 'application/octet-stream',
      'cache-control': 'private, no-store',
    });
    if (mode === 'download') {
      headers.set('content-disposition', `attachment; filename="${safeFileName}"`);
    }

    return new Response(driveRes.body, { status: 200, headers });
  } catch (err) {
    console.error('[api/media/[id]/download] GET error:', redactSensitive(err));
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Unable to download file' },
      { status: getMediaErrorStatus(err) },
    );
  }
}
