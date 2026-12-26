import type { Server } from 'node:http';
import type { Readable } from 'node:stream';
import type { UploadDriveVideoInput } from './youtube-upload.mjs';
import type { PublishFacebookInput } from './facebook-publish.mjs';
import type { PublishInstagramInput } from './instagram-publish.mjs';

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
}): Server;
