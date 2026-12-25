import { NextResponse } from 'next/server';
import { z } from 'zod';
import { requireOwnerSession } from '@/lib/auth/owner-guard';
import { getMediaErrorStatus, getValidGoogleDriveToken } from '@/lib/google/oauth';
import { getDriveFileMetadata } from '@/lib/google/drive';
import { createServerSupabaseClient } from '@/lib/supabase/server';
import { redactSensitive } from '@/lib/security/redaction';

const importSchema = z.object({
  fileIds: z.array(z.string().trim().min(1)).min(1).max(20),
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

    const parsed = importSchema.safeParse(raw);
    if (!parsed.success) {
      return NextResponse.json({ error: 'fileIds (1-20) required' }, { status: 400 });
    }

    const { accessToken } = await getValidGoogleDriveToken(session.user.id);
    const items = await Promise.all(
      parsed.data.fileIds.map((id) => getDriveFileMetadata(accessToken, id)),
    );

    const supabase = await createServerSupabaseClient();
    const rows = items
      .filter((m) => !m.isFolder)
      .map((meta) => ({
        user_id: session.user.id,
        file_name: meta.name,
        mime_type: meta.mimeType,
        file_size: meta.size,
        google_drive_file_id: meta.id,
        drive_folder_id: meta.parents[0] ?? null,
        source: 'picker' as const,
        thumbnail_url: meta.thumbnailLink,
        metadata: { modifiedTime: meta.modifiedTime },
      }));

    if (rows.length === 0) {
      return NextResponse.json({ error: 'No importable files selected' }, { status: 400 });
    }

    const { data, error } = await supabase
      .from('media_files')
      .upsert(rows, { onConflict: 'user_id,google_drive_file_id' })
      .select('*');

    if (error) {
      console.error('[api/media/import] upsert failed:', redactSensitive(error));
      return NextResponse.json({ error: 'Failed to save imported files' }, { status: 500 });
    }

    return NextResponse.json({ files: data }, { status: 201 });
  } catch (err) {
    console.error('[api/media/import] POST error:', redactSensitive(err));
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Unable to import files from Google Drive' },
      { status: getMediaErrorStatus(err) },
    );
  }
}
