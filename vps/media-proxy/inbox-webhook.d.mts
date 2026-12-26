export interface ProcessMetaInboxWebhookInput {
  webhookEventId?: string;
  platform: 'facebook' | 'instagram';
  eventType?: string;
  event: Record<string, unknown>;
  env?: Record<string, string | undefined>;
  fetchImpl?: typeof fetch;
}

export interface ProcessMetaInboxWebhookResult {
  ok: true;
  status: 'processed' | 'ignored';
}

export function processMetaInboxWebhook(
  input: ProcessMetaInboxWebhookInput,
): Promise<ProcessMetaInboxWebhookResult>;
