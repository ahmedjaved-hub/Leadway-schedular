export const DEFAULT_META_GRAPH_VERSION: 'v25.0';

export type MetaErrorType = 'auth' | 'rate_limit' | 'transient' | 'permanent';

export function getMetaGraphVersion(env?: Record<string, string | undefined>): string;

export function classifyMetaError(httpStatus: number, parsedBody: unknown): MetaErrorType;

export function makeSourceError(
  message: string,
  errorType: MetaErrorType,
  errorSource: string,
): Error & { errorType: MetaErrorType; errorSource: string };

export function scrubLogText(input: unknown): string;

export function callMetaGraph(
  url: string,
  options: {
    method?: string;
    token: string;
    body?: unknown;
    formUrlEncoded?: boolean;
    errorSource: string;
    fetchImpl?: typeof fetch;
    timeoutMs?: number;
  },
): Promise<Record<string, unknown>>;

export function fetchMetaAccountCredentials(
  socialAccountId: string,
  expectedPlatform: 'facebook' | 'instagram',
  env?: Record<string, string | undefined>,
  fetchImpl?: typeof fetch,
): Promise<{
  accountId: string;
  platformAccountId: string;
  accountName: string | null;
  accessToken: string;
}>;

export function buildTemporaryMediaUrl(input: {
  driveFileId: string;
  driveAccountId?: string;
  env?: Record<string, string | undefined>;
  ttlSeconds?: number;
}): { url: string; jti: string; exp: number };

export function fetchDriveFileMeta(
  driveFileId: string,
  driveAccountId?: string,
  env?: Record<string, string | undefined>,
  fetchImpl?: typeof fetch,
): Promise<{ id: string; name: string; mimeType: string; size: number }>;
