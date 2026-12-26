export interface PublishFacebookInput {
  facebookAccountId: string;
  driveAccountId?: string;
  caption?: string;
  title?: string;
  linkUrl?: string;
  driveFileId?: string | null;
  env?: Record<string, string | undefined>;
  fetchImpl?: typeof fetch;
  pollIntervalMs?: number;
  maxPollAttempts?: number;
  deadlineMs?: number;
}

export function publishToFacebookPage(
  input: PublishFacebookInput,
): Promise<{ ok: true; postId: string; publishedUrl: string }>;
