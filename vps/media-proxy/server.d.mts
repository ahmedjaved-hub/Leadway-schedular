import type { Server } from 'node:http';
import type { Readable } from 'node:stream';
import type { UploadDriveVideoInput } from './youtube-upload.mjs';
import type { PublishFacebookInput } from './facebook-publish.mjs';
import type { PublishInstagramInput } from './instagram-publish.mjs';
import type { SyncUnifiedInboxInput } from './inbox-sync.mjs';
import type { SendInboxReplyInput } from './inbox-reply.mjs';
import type { ProcessMetaInboxWebhookInput } from './inbox-webhook.mjs';
import type { CollectAnalyticsInput } from './analytics-collect.mjs';

export interface StreamDriveFileInput {
  fileId: string;
  accountId?: string;
  purpose: 'preview' | 'download' | 'ig_publish';
  fileName?: string;
  rangeHeader?: string;
}

export interface StreamDriveFileResult {
  status: number;
  contentType: string;
  contentLength: number | null;
  contentRange: string | null;
  fileName: string;
  purpose: 'preview' | 'download' | 'ig_publish';
  stream: Readable;
}

export function createMediaProxyServer(options: {
  secret: string;
  webhookSecret?: string;
  streamDriveFile?: (input: StreamDriveFileInput) => Promise<StreamDriveFileResult>;
  uploadToYouTube?: (input: UploadDriveVideoInput) => Promise<Record<string, unknown>>;
  publishFacebook?: (input: PublishFacebookInput) => Promise<Record<string, unknown>>;
  publishInstagram?: (input: PublishInstagramInput) => Promise<Record<string, unknown>>;
  syncInbox?: (input: SyncUnifiedInboxInput) => Promise<Record<string, unknown>>;
  replyInbox?: (input: SendInboxReplyInput) => Promise<Record<string, unknown>>;
  handleInboxWebhook?: (input: ProcessMetaInboxWebhookInput) => Promise<Record<string, unknown>>;
  collectAnalytics?: (input: CollectAnalyticsInput) => Promise<Record<string, unknown>>;
}): Server;
