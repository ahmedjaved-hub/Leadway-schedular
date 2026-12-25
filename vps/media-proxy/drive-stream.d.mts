import type { StreamDriveFileInput, StreamDriveFileResult } from './server.mjs';

export function streamDriveFileFromSupabase(
  input: StreamDriveFileInput & {
    env?: Record<string, string | undefined>;
    fetchImpl?: typeof fetch;
  },
): Promise<StreamDriveFileResult>;
