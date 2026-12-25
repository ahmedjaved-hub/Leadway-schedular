import { NextResponse } from 'next/server';
import { z } from 'zod';
import { requireOwnerSession } from '@/lib/auth/owner-guard';
import { getMediaErrorStatus, getValidGoogleDriveToken } from '@/lib/google/oauth';
import { createDriveFolder, resolveOrCreateRootFolder } from '@/lib/google/drive';
import { redactSensitive } from '@/lib/security/redaction';

const createFolderSchema = z.object({
  name: z.string().trim().min(1, 'Folder name is required').max(120),
  parentId: z.string().trim().min(1).optional(),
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

    const parsed = createFolderSchema.safeParse(raw);
    if (!parsed.success) {
      return NextResponse.json({ error: 'Invalid folder payload', issues: parsed.error.issues }, { status: 400 });
    }

    const { accessToken } = await getValidGoogleDriveToken(session.user.id);
    const parentId = parsed.data.parentId || (await resolveOrCreateRootFolder(session.user.id, accessToken));
    const folder = await createDriveFolder(accessToken, parsed.data.name, parentId);

    return NextResponse.json({ folder }, { status: 201 });
  } catch (err) {
    console.error('[api/media/folders] POST error:', redactSensitive(err));
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Failed to create folder' },
      { status: getMediaErrorStatus(err) },
    );
  }
}
