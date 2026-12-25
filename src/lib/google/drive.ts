import { createAdminSupabaseClient } from '@/lib/supabase/admin';
import { DEFAULT_USER_SETTINGS } from '@/lib/settings/schema';

export const DRIVE_FOLDER_MIME = 'application/vnd.google-apps.folder';
export const VERCEL_DIRECT_DOWNLOAD_MAX_BYTES = 4_000_000;
const DRIVE_FIELDS = 'id,name,mimeType,size,parents,thumbnailLink,modifiedTime,trashed';
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface DriveItem {
  id: string;
  name: string;
  mimeType: string;
  size: number;
  parents: string[];
  thumbnailLink: string | null;
  modifiedTime: string | null;
  isFolder: boolean;
  trashed: boolean;
}

interface RawDriveFile {
  id?: string;
  name?: string;
  mimeType?: string;
  size?: string;
  parents?: string[];
  thumbnailLink?: string;
  modifiedTime?: string;
  trashed?: boolean;
}

function normalizeDriveItem(raw: RawDriveFile): DriveItem {
  const mimeType = raw.mimeType ?? 'application/octet-stream';
  return {
    id: raw.id ?? '',
    name: raw.name ?? 'Untitled',
    mimeType,
    size: raw.size ? Number.parseInt(raw.size, 10) || 0 : 0,
    parents: raw.parents ?? [],
    thumbnailLink: raw.thumbnailLink ?? null,
    modifiedTime: raw.modifiedTime ?? null,
    isFolder: mimeType === DRIVE_FOLDER_MIME,
    trashed: Boolean(raw.trashed),
  };
}

export async function resolveDriveFileId(
  userId: string,
  idOrDriveId: string,
): Promise<string> {
  if (!UUID_PATTERN.test(idOrDriveId)) return idOrDriveId;
  const admin = createAdminSupabaseClient();
  const { data } = await admin
    .from('media_files')
    .select('google_drive_file_id')
    .eq('user_id', userId)
    .eq('id', idOrDriveId)
    .maybeSingle();
  return data?.google_drive_file_id ?? idOrDriveId;
}

export function escapeDriveQuery(input: string): string {
  return input.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
}

export function shouldUseMediaProxy(
  fileSize: number,
  mode: 'download' | 'preview',
  mimeType: string,
): boolean {
  if (mode === 'preview' && mimeType.startsWith('video/')) return true;
  return fileSize > VERCEL_DIRECT_DOWNLOAD_MAX_BYTES;
}

export async function getDriveFileMetadata(
  accessToken: string,
  fileId: string,
  fetchImpl: typeof fetch = fetch,
): Promise<DriveItem> {
  const url = `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?fields=${encodeURIComponent(DRIVE_FIELDS)}`;
  const res = await fetchImpl(url, {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  if (!res.ok) {
    throw new Error(`Drive metadata fetch failed (${res.status})`);
  }
  const raw = (await res.json()) as RawDriveFile;
  return normalizeDriveItem(raw);
}

export async function createDriveFolder(
  accessToken: string,
  name: string,
  parentId?: string,
  fetchImpl: typeof fetch = fetch,
): Promise<DriveItem> {
  const body: Record<string, unknown> = {
    name,
    mimeType: DRIVE_FOLDER_MIME,
  };
  if (parentId) {
    body.parents = [parentId];
  }

  const res = await fetchImpl(
    `https://www.googleapis.com/drive/v3/files?fields=${encodeURIComponent(DRIVE_FIELDS)}`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json; charset=UTF-8',
      },
      body: JSON.stringify(body),
    },
  );
  if (!res.ok) {
    throw new Error(`Drive create folder failed (${res.status})`);
  }
  return normalizeDriveItem((await res.json()) as RawDriveFile);
}

export async function ensureLeadwayRootFolder(
  accessToken: string,
  existingFolderId?: string | null,
  fetchImpl: typeof fetch = fetch,
): Promise<string> {
  if (existingFolderId) {
    try {
      const existing = await getDriveFileMetadata(accessToken, existingFolderId, fetchImpl);
      if (existing.id && existing.isFolder && !existing.trashed) return existing.id;
    } catch {
      // Folder may have been deleted; fall through to find or recreate
    }
  }

  const q = `name = 'Leadway Media' and mimeType = '${DRIVE_FOLDER_MIME}' and trashed = false`;
  const searchUrl = new URL('https://www.googleapis.com/drive/v3/files');
  searchUrl.searchParams.set('q', q);
  searchUrl.searchParams.set('fields', 'files(id)');
  searchUrl.searchParams.set('pageSize', '1');

  const res = await fetchImpl(searchUrl, {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  if (res.ok) {
    const data = (await res.json()) as { files?: Array<{ id?: string }> };
    if (data.files?.[0]?.id) return data.files[0].id;
  }

  const created = await createDriveFolder(accessToken, 'Leadway Media', undefined, fetchImpl);
  return created.id;
}

export async function resolveOrCreateRootFolder(
  userId: string,
  accessToken: string,
): Promise<string> {
  const admin = createAdminSupabaseClient();
  const { data: settings } = await admin
    .from('user_settings')
    .select('google_drive_root_folder_id')
    .eq('user_id', userId)
    .maybeSingle();

  const existingId = settings?.google_drive_root_folder_id ?? null;
  const resolvedId = await ensureLeadwayRootFolder(accessToken, existingId);

  if (resolvedId !== existingId) {
    await admin
      .from('user_settings')
      .upsert(
        {
          user_id: userId,
          ...DEFAULT_USER_SETTINGS,
          google_drive_root_folder_id: resolvedId,
        },
        { onConflict: 'user_id', ignoreDuplicates: true },
      );
    await admin
      .from('user_settings')
      .update({ google_drive_root_folder_id: resolvedId })
      .eq('user_id', userId);
  }

  return resolvedId;
}

export async function listDriveItems(
  accessToken: string,
  opts: { folderId: string; query?: string },
  fetchImpl: typeof fetch = fetch,
): Promise<DriveItem[]> {
  const clauses = ['trashed = false'];
  if (opts.query?.trim()) {
    clauses.push(`name contains '${escapeDriveQuery(opts.query.trim())}'`);
  } else {
    clauses.push(`'${escapeDriveQuery(opts.folderId)}' in parents`);
  }

  const url = new URL('https://www.googleapis.com/drive/v3/files');
  url.searchParams.set('q', clauses.join(' and '));
  url.searchParams.set('fields', `files(${DRIVE_FIELDS})`);
  url.searchParams.set('orderBy', 'folder,modifiedTime desc');
  url.searchParams.set('pageSize', '50');

  const res = await fetchImpl(url, {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  if (!res.ok) {
    throw new Error(`Drive list failed (${res.status})`);
  }
  const data = (await res.json()) as { files?: RawDriveFile[] };
  return (data.files ?? []).map(normalizeDriveItem);
}

export async function renameDriveItem(
  accessToken: string,
  fileId: string,
  newName: string,
  fetchImpl: typeof fetch = fetch,
): Promise<DriveItem> {
  const url = `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?fields=${encodeURIComponent(DRIVE_FIELDS)}`;
  const res = await fetchImpl(url, {
    method: 'PATCH',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json; charset=UTF-8',
    },
    body: JSON.stringify({ name: newName }),
  });
  if (!res.ok) {
    throw new Error(`Drive rename failed (${res.status})`);
  }
  return normalizeDriveItem((await res.json()) as RawDriveFile);
}

export async function initResumableUpload(
  accessToken: string,
  opts: {
    fileName: string;
    mimeType: string;
    fileSize: number;
    parentId: string;
    origin: string;
  },
  fetchImpl: typeof fetch = fetch,
): Promise<string> {
  const url = `https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&fields=${encodeURIComponent(DRIVE_FIELDS)}`;
  const res = await fetchImpl(url, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      Origin: opts.origin,
      'Content-Type': 'application/json; charset=UTF-8',
      'X-Upload-Content-Type': opts.mimeType,
      'X-Upload-Content-Length': String(opts.fileSize),
    },
    body: JSON.stringify({
      name: opts.fileName,
      mimeType: opts.mimeType,
      parents: [opts.parentId],
    }),
  });

  if (!res.ok) {
    throw new Error(`Drive resumable upload init failed (${res.status})`);
  }

  const location = res.headers.get('location');
  if (!location) {
    throw new Error('Drive did not return resumable upload Location header');
  }
  return location;
}
