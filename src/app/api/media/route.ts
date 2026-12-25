import { NextResponse } from 'next/server';
import { requireOwnerSession } from '@/lib/auth/owner-guard';
import { getValidGoogleDriveToken } from '@/lib/google/oauth';
import { listDriveItems, resolveOrCreateRootFolder } from '@/lib/google/drive';
import { createServerSupabaseClient } from '@/lib/supabase/server';
import { redactSensitive } from '@/lib/security/redaction';

export async function GET(request: Request) {
  try {
    const session = await requireOwnerSession();
    if (!session.ok) {
      return NextResponse.json({ error: session.error }, { status: session.status });
    }

    const { accessToken } = await getValidGoogleDriveToken(session.user.id);
    const rootFolderId = await resolveOrCreateRootFolder(session.user.id, accessToken);

    const url = new URL(request.url);
    const folderId = url.searchParams.get('folderId') || rootFolderId;
    const query = url.searchParams.get('q') || '';

    const items = await listDriveItems(accessToken, { folderId, query });
    const folders = items.filter((item) => item.isFolder);
    const driveFiles = items.filter((item) => !item.isFolder);

    const supabase = await createServerSupabaseClient();

    // Also include Picker-imported files from media_files when viewing root without search
    const { data: dbFiles } = await supabase
      .from('media_files')
      .select('id, file_name, mime_type, file_size, google_drive_file_id, drive_folder_id, source, thumbnail_url, created_at')
      .eq('user_id', session.user.id)
      .order('created_at', { ascending: false });

    const byDriveId = new Map((dbFiles ?? []).map((row) => [row.google_drive_file_id, row]));

    const files = driveFiles.map((f) => {
      const tracked = byDriveId.get(f.id);
      return {
        id: tracked?.id ?? null,
        googleDriveFileId: f.id,
        name: f.name,
        mimeType: f.mimeType,
        size: f.size,
        folderId: f.parents[0] ?? folderId,
        source: (tracked?.source ?? 'uploaded') as 'uploaded' | 'picker',
        thumbnailUrl: f.thumbnailLink ?? tracked?.thumbnail_url ?? null,
        modifiedTime: f.modifiedTime,
      };
    });

    // Append Picker-imported files that live outside Leadway Media folder when at root
    if (!query && folderId === rootFolderId && dbFiles) {
      const seen = new Set(files.map((f) => f.googleDriveFileId));
      for (const row of dbFiles) {
        if (row.source === 'picker' && !seen.has(row.google_drive_file_id)) {
          files.push({
            id: row.id,
            googleDriveFileId: row.google_drive_file_id,
            name: row.file_name,
            mimeType: row.mime_type,
            size: row.file_size,
            folderId: row.drive_folder_id ?? rootFolderId,
            source: 'picker',
            thumbnailUrl: row.thumbnail_url,
            modifiedTime: row.created_at,
          });
        }
      }
    }

    return NextResponse.json({
      rootFolderId,
      currentFolderId: folderId,
      folders,
      files,
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Unable to load Google Drive media';
    console.error('[api/media] GET error:', redactSensitive(err));
    const status = msg.includes('not connected') || msg.includes('reconnect') ? 400 : 500;
    return NextResponse.json({ error: msg }, { status });
  }
}
