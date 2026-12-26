export interface SyncUnifiedInboxInput {
  accountId?: string;
  platform?: 'youtube' | 'facebook' | 'instagram';
  userId?: string;
  env?: Record<string, string | undefined>;
  fetchImpl?: typeof fetch;
}

export interface SyncUnifiedInboxResult {
  ok: true;
  syncedAccounts: number;
  upsertedConversations: number;
  upsertedMessages: number;
  warnings: string[];
}

export function normalizeTimestamp(raw: unknown): string;

export function requireSupabaseEnv(
  env: Record<string, string | undefined>,
  options?: { needEncryption?: boolean },
): void;

export function supabaseRest(
  env: Record<string, string | undefined>,
  pathAndQuery: string,
  options?: {
    method?: string;
    body?: unknown;
    headers?: Record<string, string>;
    fetchImpl?: typeof fetch;
  },
): Promise<unknown>;

export function upsertConversation(
  env: Record<string, string | undefined>,
  row: Record<string, unknown>,
  options?: {
    latestDirection?: 'inbound' | 'outbound';
    preserveAuthor?: boolean;
    fetchImpl?: typeof fetch;
  },
): Promise<Record<string, unknown> | null>;

export function upsertMessages(
  env: Record<string, string | undefined>,
  rows: Array<Record<string, unknown>>,
  options?: { fetchImpl?: typeof fetch },
): Promise<Array<Record<string, unknown>>>;

export function syncUnifiedInbox(
  input?: SyncUnifiedInboxInput,
): Promise<SyncUnifiedInboxResult>;
