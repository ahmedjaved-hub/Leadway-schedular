export interface PublishInstagramInput {
  instagramAccountId: string;
  driveAccountId?: string;
  mediaKind?: 'image' | 'reel' | 'carousel';
  caption?: string;
  hashtags?: string;
  driveFileId?: string | null;
  carouselDriveFileIds?: string[];
  env?: Record<string, string | undefined>;
  fetchImpl?: typeof fetch;
  pollIntervalMs?: number;
  maxPollAttempts?: number;
  deadlineMs?: number;
}

export function publishToInstagram(
  input: PublishInstagramInput,
): Promise<{ ok: true; mediaId: string; publishedUrl: string }>;
