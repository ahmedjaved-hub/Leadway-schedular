export type AnalyticsDateRange = 'today' | '7d' | '30d' | '90d';

export interface CollectAnalyticsInput {
  userId?: string;
  accountId?: string;
  platform?: 'youtube' | 'facebook' | 'instagram';
  dateRange?: AnalyticsDateRange | string;
  env?: Record<string, string | undefined>;
  fetchImpl?: typeof fetch;
}

export interface CollectAnalyticsResult {
  ok: true;
  collectedAccounts: number;
  insertedSnapshots: number;
  collectedAt: string;
  dateRange: AnalyticsDateRange;
  warnings: string[];
}

export function collectAnalyticsSnapshots(
  input?: CollectAnalyticsInput,
): Promise<CollectAnalyticsResult>;
