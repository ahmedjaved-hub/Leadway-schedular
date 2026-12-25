import { NextResponse } from 'next/server';
import { z } from 'zod';
import { requireOwnerSession } from '@/lib/auth/owner-guard';
import { getServerEnv } from '@/lib/env';
import { getMediaErrorStatus, getValidGoogleDriveToken } from '@/lib/google/oauth';
import { initResumableUpload, resolveOrCreateRootFolder } from '@/lib/google/drive';
import { redactSensitive } from '@/lib/security/redaction';

const uploadSessionSchema = z.object({
  fileName: z.string().trim().min(1).max(255),
  mimeType: z.string().trim().min(1).max(120),
  fileSize: z.number().int().min(1),
  folderId: z.string().trim().min(1).optional(),
});

export async function POST(request: Request) {
  try {
    const session = await requireOwnerSession();
    if (!session.ok) {
      return NextResponse.json({ error: session.error }, { status: session.status });
    }

    let raw: unknown;
    try {
      raw = await request.json();
    } catch {
      return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 });
    }

    const parsed = uploadSessionSchema.safeParse(raw);
    if (!parsed.success) {
      return NextResponse.json({ error: 'Invalid upload metadata', issues: parsed.error.issues }, { status: 400 });
    }

    const env = getServerEnv();
    const { accessToken } = await getValidGoogleDriveToken(session.user.id);
    const parentId = parsed.data.folderId || (await resolveOrCreateRootFolder(session.user.id, accessToken));

    // Match the calling browser Origin if present so local dev and Vercel prod both satisfy Google CORS.
    const requestOrigin = request.headers.get('origin') || env.NEXT_PUBLIC_APP_URL;

    const uploadUrl = await initResumableUpload(accessToken, {
      fileName: parsed.data.fileName,
      mimeType: parsed.data.mimeType,
      fileSize: parsed.data.fileSize,
      parentId,
      origin: requestOrigin,
    });

    return NextResponse.json({ uploadUrl, folderId: parentId });
  } catch (err) {
    console.error('[api/media/upload-session] POST error:', redactSensitive(err));
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Unable to start upload session' },
      { status: getMediaErrorStatus(err) },
    );
  }
}
