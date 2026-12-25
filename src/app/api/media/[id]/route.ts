import { NextResponse } from 'next/server';
import { z } from 'zod';
import { requireOwnerSession } from '@/lib/auth/owner-guard';
import { getMediaErrorStatus, getValidGoogleDriveToken } from '@/lib/google/oauth';
import { renameDriveItem, resolveDriveFileId } from '@/lib/google/drive';
import { createServerSupabaseClient } from '@/lib/supabase/server';
import { redactSensitive } from '@/lib/security/redaction';

const renameSchema = z.object({
  name: z.string().trim().min(1, 'Name is required').max(255),
});

export async function PATCH(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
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

    const parsed = renameSchema.safeParse(raw);
    if (!parsed.success) {
      return NextResponse.json({ error: 'Invalid name' }, { status: 400 });
    }

    const { id } = await context.params;
    const driveFileId = await resolveDriveFileId(session.user.id, id);
    const { accessToken } = await getValidGoogleDriveToken(session.user.id);
    const renamed = await renameDriveItem(accessToken, driveFileId, parsed.data.name);

    const supabase = await createServerSupabaseClient();
    await supabase
      .from('media_files')
      .update({ file_name: renamed.name })
      .eq('user_id', session.user.id)
      .eq('google_drive_file_id', driveFileId);

    return NextResponse.json({ item: renamed });
  } catch (err) {
    console.error('[api/media/[id]] PATCH error:', redactSensitive(err));
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Failed to rename item' },
      { status: getMediaErrorStatus(err) },
    );
  }
}
