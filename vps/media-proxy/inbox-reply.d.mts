export interface SendInboxReplyInput {
  conversationId: string;
  userId: string;
  messageText: string;
  env?: Record<string, string | undefined>;
  fetchImpl?: typeof fetch;
}

export interface SendInboxReplyResult {
  ok: true;
  platformMessageId: string;
  message: Record<string, unknown> | null;
}

export function sendInboxReply(input: SendInboxReplyInput): Promise<SendInboxReplyResult>;
