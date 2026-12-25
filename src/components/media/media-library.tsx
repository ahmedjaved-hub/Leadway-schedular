'use client';

import { useCallback, useEffect, useRef, useState, type ChangeEvent, type FormEvent } from 'react';
import {
  Check,
  Download,
  Eye,
  File,
  Film,
  Folder,
  FolderPlus,
  Image as ImageIcon,
  Pencil,
  Search,
  Upload,
  X,
} from 'lucide-react';
import { GooglePickerButton, type GooglePickerConfig } from '@/components/media/google-picker-button';

export interface MediaFileItem {
  id: string | null;
  googleDriveFileId: string;
  name: string;
  mimeType: string;
  size: number;
  folderId: string;
  source: 'uploaded' | 'picker';
  thumbnailUrl: string | null;
  modifiedTime: string | null;
}

interface FolderItem {
  id: string;
  name: string;
}

function formatBytes(bytes: number): string {
  if (!bytes) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  let idx = 0;
  let value = bytes;
  while (value >= 1024 && idx < units.length - 1) {
    value /= 1024;
    idx++;
  }
  return `${value.toFixed(idx === 0 ? 0 : 1)} ${units[idx]}`;
}

function uploadFileWithProgress(
  uploadUrl: string,
  file: File,
  onProgress: (pct: number) => void,
): Promise<{ id: string }> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('PUT', uploadUrl);
    xhr.setRequestHeader('Content-Type', file.type || 'application/octet-stream');

    xhr.upload.onprogress = (ev) => {
      if (ev.lengthComputable) {
        onProgress(Math.round((ev.loaded / ev.total) * 100));
      }
    };

    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) {
        try {
          const parsed = JSON.parse(xhr.responseText) as { id?: string };
          if (!parsed.id) return reject(new Error('Google Drive did not return file ID'));
          resolve({ id: parsed.id });
        } catch {
          reject(new Error('Invalid response from Google Drive upload'));
        }
      } else {
        reject(new Error(`Google Drive upload failed (${xhr.status})`));
      }
    };

    xhr.onerror = () => reject(new Error('Network/CORS error during Google Drive upload'));
    xhr.send(file);
  });
}

export function MediaLibrary({
  connected,
  pickerConfig,
  onSelectMedia,
}: {
  connected: boolean;
  pickerConfig: GooglePickerConfig;
  onSelectMedia?: (file: MediaFileItem) => void;
}) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [breadcrumbs, setBreadcrumbs] = useState<Array<{ id: string; name: string }>>([]);
  const [currentFolderId, setCurrentFolderId] = useState<string>('');
  const [folders, setFolders] = useState<FolderItem[]>([]);
  const [files, setFiles] = useState<MediaFileItem[]>([]);
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(connected);
  const [error, setError] = useState<string | null>(null);

  const [newFolderOpen, setNewFolderOpen] = useState(false);
  const [newFolderName, setNewFolderName] = useState('');
  const [uploadPct, setUploadPct] = useState<number | null>(null);

  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState('');
  const [previewItem, setPreviewItem] = useState<MediaFileItem | null>(null);

  const loadFolder = useCallback(async (folderId?: string, query?: string) => {
    setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams();
      if (folderId) params.set('folderId', folderId);
      if (query?.trim()) params.set('q', query.trim());

      const res = await fetch(`/api/media?${params.toString()}`);
      const body = (await res.json()) as {
        rootFolderId?: string;
        currentFolderId?: string;
        folders?: FolderItem[];
        files?: MediaFileItem[];
        error?: string;
      };

      if (!res.ok) {
        setError(body.error ?? 'Unable to load Google Drive files');
        return;
      }

      const rootId = body.rootFolderId ?? '';
      setCurrentFolderId(body.currentFolderId ?? rootId);
      setFolders(body.folders ?? []);
      setFiles(body.files ?? []);
      setBreadcrumbs((prev) =>
        prev.length === 0 && rootId ? [{ id: rootId, name: 'Leadway Media' }] : prev,
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load media library');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (connected) {
      void loadFolder();
    }
  }, [connected, loadFolder]);

  async function handleSearch(event: FormEvent) {
    event.preventDefault();
    await loadFolder(currentFolderId, search);
  }

  async function handleCreateFolder(event: FormEvent) {
    event.preventDefault();
    if (!newFolderName.trim()) return;
    setError(null);
    const res = await fetch('/api/media/folders', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: newFolderName.trim(), parentId: currentFolderId || undefined }),
    });
    const body = (await res.json()) as { error?: string };
    if (!res.ok) {
      setError(body.error ?? 'Failed to create folder');
      return;
    }
    setNewFolderName('');
    setNewFolderOpen(false);
    await loadFolder(currentFolderId, search);
  }

  async function handleFileUpload(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    if (!file) return;
    event.target.value = '';
    setError(null);
    setUploadPct(0);

    try {
      const initRes = await fetch('/api/media/upload-session', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          fileName: file.name,
          mimeType: file.type || 'application/octet-stream',
          fileSize: file.size,
          folderId: currentFolderId || undefined,
        }),
      });
      const initBody = (await initRes.json()) as {
        uploadUrl?: string;
        folderId?: string;
        error?: string;
      };
      if (!initRes.ok || !initBody.uploadUrl) {
        throw new Error(initBody.error ?? 'Could not initiate upload session');
      }

      const uploaded = await uploadFileWithProgress(initBody.uploadUrl, file, setUploadPct);

      const completeRes = await fetch('/api/media/complete', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          googleDriveFileId: uploaded.id,
          folderId: initBody.folderId ?? (currentFolderId || undefined),
        }),
      });
      if (!completeRes.ok) {
        const errBody = (await completeRes.json()) as { error?: string };
        throw new Error(errBody.error ?? 'Uploaded to Drive, but saving metadata failed');
      }

      await loadFolder(currentFolderId, search);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Upload failed');
    } finally {
      setUploadPct(null);
    }
  }

  async function handleRenameSubmit(driveId: string) {
    if (!renameValue.trim()) return;
    setError(null);
    const res = await fetch(`/api/media/${encodeURIComponent(driveId)}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: renameValue.trim() }),
    });
    if (!res.ok) {
      const body = (await res.json()) as { error?: string };
      setError(body.error ?? 'Rename failed');
      return;
    }
    setRenamingId(null);
    await loadFolder(currentFolderId, search);
  }

  if (!connected) {
    return (
      <div className="rounded-2xl border border-slate-200 bg-white p-8 text-center shadow-sm">
        <h2 className="text-lg font-semibold text-slate-900">Connect Google Drive</h2>
        <p className="mx-auto mt-2 max-w-md text-sm text-slate-600">
          Leadway uses Google Drive (<code className="font-mono text-xs">drive.file</code>) as your
          primary media repository for images and videos, plus Google Picker to import existing
          files.
        </p>
        <a
          href="/api/oauth/google/drive/start"
          className="mt-5 inline-flex items-center gap-2 rounded-lg bg-slate-900 px-4 py-2.5 text-sm font-medium text-white hover:bg-slate-800"
        >
          Connect Google Drive
        </a>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {/* Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
        <form onSubmit={handleSearch} className="flex flex-1 items-center gap-2">
          <div className="relative flex-1 max-w-sm">
            <Search className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-slate-400" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search Drive files..."
              className="w-full rounded-lg border border-slate-300 py-2 pl-9 pr-3 text-xs text-slate-900"
            />
          </div>
          <button
            type="submit"
            className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
          >
            Search
          </button>
        </form>

        <div className="flex flex-wrap items-center gap-2">
          <input
            ref={fileInputRef}
            type="file"
            accept="image/*,video/*"
            onChange={handleFileUpload}
            className="hidden"
          />
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            disabled={uploadPct !== null}
            className="inline-flex items-center gap-2 rounded-lg bg-slate-900 px-3 py-2 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-60"
          >
            <Upload className="h-3.5 w-3.5" />
            {uploadPct !== null ? `Uploading ${uploadPct}%` : 'Upload Media'}
          </button>

          <GooglePickerButton
            config={pickerConfig}
            onImported={() => void loadFolder(currentFolderId, search)}
            onError={(msg) => setError(msg)}
          />

          <button
            type="button"
            onClick={() => setNewFolderOpen((v) => !v)}
            className="inline-flex items-center gap-2 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
          >
            <FolderPlus className="h-3.5 w-3.5" />
            New Folder
          </button>
        </div>
      </div>

      {newFolderOpen && (
        <form
          onSubmit={handleCreateFolder}
          className="flex items-center gap-2 rounded-xl border border-slate-200 bg-white p-3 shadow-sm"
        >
          <input
            type="text"
            value={newFolderName}
            onChange={(e) => setNewFolderName(e.target.value)}
            placeholder="Folder name (e.g. YouTube Shorts)"
            className="flex-1 rounded-lg border border-slate-300 px-3 py-1.5 text-xs text-slate-900"
          />
          <button
            type="submit"
            className="rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-medium text-white"
          >
            Create
          </button>
          <button
            type="button"
            onClick={() => setNewFolderOpen(false)}
            className="rounded-lg px-2 py-1.5 text-xs text-slate-500 hover:bg-slate-100"
          >
            Cancel
          </button>
        </form>
      )}

      {uploadPct !== null && (
        <div className="rounded-xl border border-blue-200 bg-blue-50 p-3 text-xs text-blue-900">
          <div className="flex justify-between font-medium">
            <span>Uploading directly to Google Drive...</span>
            <span>{uploadPct}%</span>
          </div>
          <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-blue-200">
            <div className="h-full bg-blue-600 transition-all" style={{ width: `${uploadPct}%` }} />
          </div>
        </div>
      )}

      {error && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-xs text-red-700">
          <span>{error}</span>
          {/reconnect|revoked|expired/i.test(error) && (
            <a
              href="/api/oauth/google/drive/start"
              className="font-semibold underline hover:text-red-900"
            >
              Reconnect Google Drive
            </a>
          )}
        </div>
      )}

      {/* Breadcrumbs */}
      {breadcrumbs.length > 0 && (
        <div className="flex flex-wrap items-center gap-1 text-xs text-slate-600">
          {breadcrumbs.map((crumb, idx) => (
            <span key={crumb.id} className="flex items-center gap-1">
              {idx > 0 && <span>/</span>}
              <button
                type="button"
                onClick={() => {
                  const next = breadcrumbs.slice(0, idx + 1);
                  setBreadcrumbs(next);
                  setSearch('');
                  void loadFolder(crumb.id, '');
                }}
                className="rounded px-1.5 py-0.5 font-medium hover:bg-slate-200 hover:text-slate-900"
              >
                {crumb.name}
              </button>
            </span>
          ))}
        </div>
      )}

      {/* Content list */}
      <div className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm">
        {loading ? (
          <p className="p-6 text-sm text-slate-500">Loading Google Drive files...</p>
        ) : folders.length === 0 && files.length === 0 ? (
          <p className="p-6 text-sm text-slate-500">
            This folder is empty. Upload an image/video or import existing files with Google Picker.
          </p>
        ) : (
          <ul className="divide-y divide-slate-100">
            {folders.map((folder) => (
              <li
                key={folder.id}
                className="flex items-center justify-between gap-3 px-4 py-3 hover:bg-slate-50"
              >
                <button
                  type="button"
                  onClick={() => {
                    setBreadcrumbs((prev) => [...prev, { id: folder.id, name: folder.name }]);
                    setSearch('');
                    void loadFolder(folder.id, '');
                  }}
                  className="flex min-w-0 flex-1 items-center gap-3 text-left"
                >
                  <Folder className="h-4 w-4 shrink-0 text-amber-500" />
                  <span className="truncate text-sm font-medium text-slate-800">{folder.name}</span>
                </button>
              </li>
            ))}

            {files.map((file) => {
              const isVideo = file.mimeType.startsWith('video/');
              const isImage = file.mimeType.startsWith('image/');
              return (
                <li
                  key={file.googleDriveFileId}
                  className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 hover:bg-slate-50"
                >
                  <div className="flex min-w-0 flex-1 items-center gap-3">
                    {isVideo ? (
                      <Film className="h-4 w-4 shrink-0 text-indigo-500" />
                    ) : isImage ? (
                      <ImageIcon className="h-4 w-4 shrink-0 text-emerald-500" />
                    ) : (
                      <File className="h-4 w-4 shrink-0 text-slate-400" />
                    )}
                    <div className="min-w-0 flex-1">
                      {renamingId === file.googleDriveFileId ? (
                        <div className="flex items-center gap-1.5">
                          <input
                            type="text"
                            value={renameValue}
                            onChange={(e) => setRenameValue(e.target.value)}
                            className="w-56 rounded border border-slate-300 px-2 py-1 text-xs"
                          />
                          <button
                            type="button"
                            onClick={() => void handleRenameSubmit(file.googleDriveFileId)}
                            className="rounded bg-slate-900 p-1 text-white"
                            aria-label="Save name"
                          >
                            <Check className="h-3.5 w-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => setRenamingId(null)}
                            className="rounded p-1 text-slate-500 hover:bg-slate-200"
                            aria-label="Cancel rename"
                          >
                            <X className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      ) : (
                        <p className="truncate text-sm font-medium text-slate-800">{file.name}</p>
                      )}
                      <p className="text-xs text-slate-500">
                        {formatBytes(file.size)} · {file.mimeType}
                        {file.source === 'picker' ? ' · Imported via Picker' : ''}
                      </p>
                    </div>
                  </div>

                  <div className="flex items-center gap-1.5">
                    {(isImage || isVideo) && (
                      <button
                        type="button"
                        onClick={() => setPreviewItem(file)}
                        className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-700 hover:bg-slate-50"
                      >
                        <Eye className="h-3.5 w-3.5" />
                        Preview
                      </button>
                    )}
                    <a
                      href={`/api/media/${encodeURIComponent(file.googleDriveFileId)}/download?mode=download`}
                      className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-700 hover:bg-slate-50"
                    >
                      <Download className="h-3.5 w-3.5" />
                      Download
                    </a>
                    <button
                      type="button"
                      onClick={() => {
                        setRenamingId(file.googleDriveFileId);
                        setRenameValue(file.name);
                      }}
                      className="rounded-lg border border-slate-200 bg-white p-1.5 text-slate-600 hover:bg-slate-50"
                      aria-label={`Rename ${file.name}`}
                    >
                      <Pencil className="h-3.5 w-3.5" />
                    </button>
                    {onSelectMedia && (
                      <button
                        type="button"
                        onClick={() => onSelectMedia(file)}
                        className="rounded-lg bg-slate-900 px-2.5 py-1.5 text-xs font-medium text-white hover:bg-slate-800"
                      >
                        Select
                      </button>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </div>

      {/* Preview Modal */}
      {previewItem && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-4">
          <div className="w-full max-w-3xl overflow-hidden rounded-2xl bg-white shadow-xl">
            <div className="flex items-center justify-between border-b border-slate-200 px-5 py-3">
              <p className="truncate text-sm font-semibold text-slate-900">{previewItem.name}</p>
              <button
                type="button"
                onClick={() => setPreviewItem(null)}
                className="rounded-lg p-1 text-slate-500 hover:bg-slate-100"
                aria-label="Close preview"
              >
                <X className="h-5 w-5" />
              </button>
            </div>
            <div className="flex max-h-[75vh] items-center justify-center bg-slate-950 p-4">
              {previewItem.mimeType.startsWith('video/') ? (
                <video
                  controls
                  className="max-h-[68vh] w-full rounded"
                  src={`/api/media/${encodeURIComponent(previewItem.googleDriveFileId)}/download?mode=preview`}
                />
              ) : (
                // eslint-disable-next-line @next/next/no-img-element
                <img
                  alt={previewItem.name}
                  className="max-h-[68vh] rounded object-contain"
                  src={`/api/media/${encodeURIComponent(previewItem.googleDriveFileId)}/download?mode=preview`}
                />
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
