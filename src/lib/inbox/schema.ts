import { z } from 'zod';
import type { ConnectionStatus, ConversationRow, MessageDirection, Platform } from '@/lib/db/types';

export const INBOX_STANDARD_ACCESS_NOTICE =
  'Meta Standard Access limitation: YouTube comments/replies and supported Facebook and Instagram post comments work immediately. Public-follower Messenger & Instagram DMs and live non-admin Meta webhooks require Meta Advanced Access (App Review).';

export const conversationIdSchema = z.string().uuid('Invalid conversation ID');

export const inboxQuerySchema = z.object({
  platform: z.enum(['all', 'youtube', 'facebook', 'instagram']).default('all'),
  accountId: z.string().uuid().optional(),
  readStatus: z.enum(['all', 'unread', 'read']).default('all'),
  unansweredOnly: z
    .union([z.boolean(), z.string()])
    .optional()
    .default(false)
    .transform((val) => val === true || val === 'true' || val === '1'),
  q: z.string().trim().max(120).optional().default(''),
});

export const patchConversationSchema = z.object({
  read_status: z.boolean(),
});

export const replyConversationSchema = z.object({
  messageText: z
    .string()
    .trim()
    .min(1, 'Reply message cannot be empty')
    .max(2000, 'Reply must be at most 2000 characters'),
});

export const syncInboxSchema = z.object({
  accountId: z.string().uuid().optional(),
  platform: z.enum(['youtube', 'facebook', 'instagram']).optional(),
});

export type InboxQuery = z.infer<typeof inboxQuerySchema>;
export type PatchConversationInput = z.infer<typeof patchConversationSchema>;
export type ReplyConversationInput = z.infer<typeof replyConversationSchema>;
export type SyncInboxInput = z.infer<typeof syncInboxSchema>;

export interface InboxAccountSummary {
  id: string;
  platform: Platform;
  account_name: string;
  username: string | null;
  connection_status: ConnectionStatus;
}

export interface InboxLatestMessage {
  id: string;
  message_text: string | null;
  sender_name: string | null;
  direction: MessageDirection;
  message_timestamp: string;
}

export interface InboxConversationItem extends ConversationRow {
  social_accounts: InboxAccountSummary | null;
  latest_message: InboxLatestMessage | null;
}

export interface InboxSummary {
  total: number;
  unread: number;
  unanswered: number;
}

export function normalizeJoinedAccount(raw: unknown): InboxAccountSummary | null {
  if (!raw) return null;
  if (Array.isArray(raw)) {
    return (raw[0] as InboxAccountSummary | undefined) ?? null;
  }
  if (typeof raw === 'object') {
    return raw as InboxAccountSummary;
  }
  return null;
}

export function isSafeHttpUrl(url: string | null | undefined): boolean {
  if (!url) return false;
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

export function matchesInboxSearch(
  conversation: {
    sender_name?: string | null;
    associated_post_id?: string | null;
    platform_conversation_id?: string | null;
  },
  latestMessageText: string | null | undefined,
  query: string,
): boolean {
  const needle = query.trim().toLowerCase();
  if (!needle) return true;

  const haystacks = [
    conversation.sender_name,
    conversation.associated_post_id,
    conversation.platform_conversation_id,
    latestMessageText,
  ];
  return haystacks.some((value) => typeof value === 'string' && value.toLowerCase().includes(needle));
}
