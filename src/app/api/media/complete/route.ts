import { NextResponse } from 'next/server';
import { z } from 'zod';
import { requireOwnerSession } from '@/lib/auth/owner-guard';
import { getMediaErrorStatus, getValidGoogleDriveToken } from '@/lib/google/oauth';
import { getDriveFileMetadata } from '@/lib/google/drive';
import { createServerSupabaseClient } from '@/lib/supabase/server';
import { redactSensitive } from '@/lib/security/redaction';

const completeSchema = z.object({
  googleDriveFileId: z.string().trim().min(1),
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

    const parsed = completeSchema.safeParse(raw);
    if (!parsed.success) {
      return NextResponse.json({ error: 'Invalid upload completion payload' }, { status: 400 });
    }

    const { accessToken } = await getValidGoogleDriveToken(session.user.id);
    const meta = await getDriveFileMetadata(accessToken, parsed.data.googleDriveFileId);

    const supabase = await createServerSupabaseClient();
    const { data, error } = await supabase
      .from('media_files')
      .upsert(
        {
          user_id: session.user.id,
          file_name: meta.name,
          mime_type: meta.mimeType,
          file_size: meta.size,
          google_drive_file_id: meta.id,
          drive_folder_id: meta.parents[0] ?? parsed.data.folderId ?? null,
          source: 'uploaded',
          thumbnail_url: meta.thumbnailLink,
          metadata: { modifiedTime: meta.modifiedTime },
        },
        { onConflict: 'user_id,google_drive_file_id' },
      )
      .select('*')
      .single();

    if (error) {
      console.error('[api/media/complete] upsert failed:', redactSensitive(error));
      return NextResponse.json({ error: 'Failed to save media record' }, { status: 500 });
    }

    return NextResponse.json({ file: data }, { status: 201 });
  } catch (err) {
    console.error('[api/media/complete] POST error:', redactSensitive(err));
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Unable to finalize upload' },
      { status: getMediaErrorStatus(err) },
    );
  }
}
