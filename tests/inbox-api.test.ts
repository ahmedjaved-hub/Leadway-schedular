import { describe, expect, it } from 'vitest';
import {
  INBOX_STANDARD_ACCESS_NOTICE,
  conversationIdSchema,
  formatAccountHandle,
  inboxQuerySchema,
  isSafeHttpUrl,
  matchesInboxSearch,
  patchConversationSchema,
  replyConversationSchema,
  summarizeInboxSyncPayload,
  syncInboxSchema,
} from '@/lib/inbox/schema';

describe('inboxQuerySchema', () => {
  it('applies defaults when query parameters are omitted', () => {
    const parsed = inboxQuerySchema.parse({});
    expect(parsed).toEqual({
      platform: 'all',
      accountId: undefined,
      readStatus: 'all',
      unansweredOnly: false,
      q: '',
    });
  });

  it('parses valid filters and transforms unansweredOnly strings', () => {
    const accountId = '11111111-1111-4111-8111-111111111111';
    expect(
      inboxQuerySchema.parse({
        platform: 'youtube',
        accountId,
        readStatus: 'unread',
        unansweredOnly: 'true',
        q: '  pricing question  ',
      }),
    ).toEqual({
      platform: 'youtube',
      accountId,
      readStatus: 'unread',
      unansweredOnly: true,
      q: 'pricing question',
    });

    expect(inboxQuerySchema.parse({ unansweredOnly: '1' }).unansweredOnly).toBe(true);
    expect(inboxQuerySchema.parse({ unansweredOnly: true }).unansweredOnly).toBe(true);
    expect(inboxQuerySchema.parse({ unansweredOnly: 'false' }).unansweredOnly).toBe(false);
    expect(inboxQuerySchema.parse({ unansweredOnly: '0' }).unansweredOnly).toBe(false);
  });

  it('rejects invalid platform, accountId, readStatus, or overly long query', () => {
    expect(inboxQuerySchema.safeParse({ platform: 'tiktok' }).success).toBe(false);
    expect(inboxQuerySchema.safeParse({ accountId: 'not-a-uuid' }).success).toBe(false);
    expect(inboxQuerySchema.safeParse({ readStatus: 'archived' }).success).toBe(false);
    expect(inboxQuerySchema.safeParse({ q: 'a'.repeat(121) }).success).toBe(false);
  });
});

describe('patchConversationSchema', () => {
  it('accepts boolean read_status values', () => {
    expect(patchConversationSchema.parse({ read_status: true })).toEqual({ read_status: true });
    expect(patchConversationSchema.parse({ read_status: false })).toEqual({ read_status: false });
  });

  it('rejects missing or non-boolean read_status', () => {
    expect(patchConversationSchema.safeParse({}).success).toBe(false);
    expect(patchConversationSchema.safeParse({ read_status: 'true' }).success).toBe(false);
  });
});

describe('replyConversationSchema', () => {
  it('accepts trimmed non-empty replies up to 2000 characters', () => {
    expect(replyConversationSchema.parse({ messageText: '  Thanks for commenting!  ' })).toEqual({
      messageText: 'Thanks for commenting!',
    });
    expect(replyConversationSchema.safeParse({ messageText: 'x'.repeat(2000) }).success).toBe(true);
  });

  it('rejects empty, whitespace-only, and >2000 character replies', () => {
    expect(replyConversationSchema.safeParse({ messageText: '' }).success).toBe(false);
    expect(replyConversationSchema.safeParse({ messageText: '    ' }).success).toBe(false);
    expect(replyConversationSchema.safeParse({ messageText: 'x'.repeat(2001) }).success).toBe(false);
  });
});

describe('matchesInboxSearch', () => {
  const sampleConversation = {
    sender_name: 'Amina Tariq',
    associated_post_id: 'yt_video_98765',
    platform_conversation_id: 'thread_ABC_123',
  };

  it('returns true for empty or whitespace queries', () => {
    expect(matchesInboxSearch(sampleConversation, null, '')).toBe(true);
    expect(matchesInboxSearch(sampleConversation, null, '   ')).toBe(true);
  });

  it('matches sender_name, associated_post_id, platform_conversation_id, and latestMessageText case-insensitively', () => {
    expect(matchesInboxSearch(sampleConversation, 'Hello there', 'amina')).toBe(true);
    expect(matchesInboxSearch(sampleConversation, 'Hello there', 'VIDEO_987')).toBe(true);
    expect(matchesInboxSearch(sampleConversation, 'Hello there', 'abc_123')).toBe(true);
    expect(matchesInboxSearch(sampleConversation, 'Does this ship to Lahore?', 'lahore')).toBe(true);
  });

  it('returns false when query does not match any field', () => {
    expect(matchesInboxSearch(sampleConversation, 'Great video!', 'karachi')).toBe(false);
    expect(
      matchesInboxSearch(
        { sender_name: null, associated_post_id: null, platform_conversation_id: 'id-1' },
        null,
        'missing',
      ),
    ).toBe(false);
  });
});

describe('INBOX_STANDARD_ACCESS_NOTICE', () => {
  it('explicitly documents Meta Standard Access and Advanced Access limitations', () => {
    expect(INBOX_STANDARD_ACCESS_NOTICE).toMatch(/Standard Access/i);
    expect(INBOX_STANDARD_ACCESS_NOTICE).toMatch(/Advanced Access/i);
    expect(INBOX_STANDARD_ACCESS_NOTICE).toMatch(/YouTube/i);
    expect(INBOX_STANDARD_ACCESS_NOTICE).toMatch(/DMs?/i);
  });
});

describe('inbox helper validators', () => {
  it('validates conversation IDs and sync filters', () => {
    const validUuid = '22222222-2222-4222-8222-222222222222';
    expect(conversationIdSchema.safeParse(validUuid).success).toBe(true);
    expect(conversationIdSchema.safeParse('not-a-uuid').success).toBe(false);

    expect(syncInboxSchema.parse({})).toEqual({});
    expect(syncInboxSchema.parse({ accountId: validUuid, platform: 'instagram' })).toEqual({
      accountId: validUuid,
      platform: 'instagram',
    });
    expect(syncInboxSchema.safeParse({ platform: 'all' }).success).toBe(false);
  });

  it('allows only http and https external post URLs', () => {
    expect(isSafeHttpUrl('https://www.youtube.com/watch?v=abc123')).toBe(true);
    expect(isSafeHttpUrl('http://example.com/post/1')).toBe(true);
    expect(isSafeHttpUrl('javascript:alert(1)')).toBe(false);
    expect(isSafeHttpUrl(null)).toBe(false);
  });
});

describe('summarizeInboxSyncPayload', () => {
  it('summarizes syncedAccounts, upsertedConversations, upsertedMessages, and warnings', () => {
    expect(
      summarizeInboxSyncPayload({
        syncedAccounts: 2,
        upsertedConversations: 5,
        upsertedMessages: 12,
        warnings: ['  Rate limit near threshold  ', { message: 'Instagram DM skipped' }, ''],
      }),
    ).toEqual({
      message: 'Synced 2 account(s): 5 conversation(s), 12 message(s).',
      warnings: ['Rate limit near threshold', 'Instagram DM skipped'],
    });
  });

  it('supports fallback count keys when upserted* keys are absent', () => {
    expect(
      summarizeInboxSyncPayload({
        syncedConversations: 3,
        syncedMessages: 7,
      }),
    ).toEqual({
      message: 'Synced 3 conversation(s), 7 message(s).',
      warnings: [],
    });

    expect(
      summarizeInboxSyncPayload({
        conversationsSynced: 1,
        messagesSynced: 4,
      }),
    ).toEqual({
      message: 'Synced 1 conversation(s), 4 message(s).',
      warnings: [],
    });

    expect(
      summarizeInboxSyncPayload({
        conversations: 2,
        messages: 9,
      }),
    ).toEqual({
      message: 'Synced 2 conversation(s), 9 message(s).',
      warnings: [],
    });
  });

  it('returns default completion message when counts are absent or payload is null', () => {
    expect(summarizeInboxSyncPayload(null)).toEqual({
      message: 'Inbox sync completed.',
      warnings: [],
    });
    expect(summarizeInboxSyncPayload({})).toEqual({
      message: 'Inbox sync completed.',
      warnings: [],
    });
    expect(summarizeInboxSyncPayload({ syncedAccounts: 3 })).toEqual({
      message: 'Synced 3 account(s).',
      warnings: [],
    });
  });
});

describe('formatAccountHandle', () => {
  it('strips leading @ signs and prefixes a single @', () => {
    expect(formatAccountHandle('@brand')).toBe('@brand');
    expect(formatAccountHandle('brand')).toBe('@brand');
    expect(formatAccountHandle('@@brand')).toBe('@brand');
    expect(formatAccountHandle('  @@@brand_official  ')).toBe('@brand_official');
  });

  it('returns null for empty, nullish, or @-only inputs', () => {
    expect(formatAccountHandle(null)).toBeNull();
    expect(formatAccountHandle(undefined)).toBeNull();
    expect(formatAccountHandle('')).toBeNull();
    expect(formatAccountHandle('   ')).toBeNull();
    expect(formatAccountHandle('@@@')).toBeNull();
  });
});
