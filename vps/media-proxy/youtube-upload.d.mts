export interface UploadDriveVideoInput {
  driveFileId: string;
  driveAccountId?: string;
  youtubeAccountId: string;
  title: string;
  description?: string;
  tags?: string[];
  categoryId?: string;
  privacyStatus?: 'public' | 'unlisted' | 'private';
  env?: Record<string, string | undefined>;
  fetchImpl?: typeof fetch;
}

export function uploadDriveVideoToYouTube(
  input: UploadDriveVideoInput,
): Promise<{ ok: true; videoId: string; publishedUrl: string }>;
