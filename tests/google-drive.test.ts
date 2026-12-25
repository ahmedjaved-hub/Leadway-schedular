import { describe, expect, it } from 'vitest';
import {
  VERCEL_DIRECT_DOWNLOAD_MAX_BYTES,
  escapeDriveQuery,
  initResumableUpload,
  shouldUseMediaProxy,
} from '@/lib/google/drive';

describe('Google Drive v3 client helpers', () => {
  it('escapes single quotes and backslashes for Drive q= queries', () => {
    expect(escapeDriveQuery(`Promo's \\ 2026`)).toBe(`Promo\\'s \\\\ 2026`);
  });

  it('routes >4 MB downloads and all video previews through leadway-media-proxy', () => {
    expect(shouldUseMediaProxy(1_000_000, 'download', 'image/png')).toBe(false);
    expect(shouldUseMediaProxy(VERCEL_DIRECT_DOWNLOAD_MAX_BYTES + 1, 'download', 'image/png')).toBe(true);
    expect(shouldUseMediaProxy(1_000_000, 'preview', 'video/mp4')).toBe(true);
  });

  it('initiates Drive resumable upload with Origin and content headers and returns Location URI', async () => {
    let seenHeaders: Record<string, string> = {};
    const fakeFetch = async (_url: string | URL | Request, init?: RequestInit) => {
      seenHeaders = Object.fromEntries(new Headers(init?.headers).entries());
      return new Response(null, {
        status: 200,
        headers: {
          Location:
            'https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&upload_id=abc',
        },
      });
    };

    const uploadUrl = await initResumableUpload(
      'ya29.test',
      {
        fileName: 'reel.mp4',
        mimeType: 'video/mp4',
        fileSize: 55_000_000,
        parentId: 'folder-123',
        origin: 'https://leadway.vercel.app',
      },
      fakeFetch as typeof fetch,
    );

    expect(uploadUrl).toContain('upload_id=abc');
    expect(seenHeaders.origin).toBe('https://leadway.vercel.app');
    expect(seenHeaders['x-upload-content-type']).toBe('video/mp4');
    expect(seenHeaders['x-upload-content-length']).toBe('55000000');
  });
});
