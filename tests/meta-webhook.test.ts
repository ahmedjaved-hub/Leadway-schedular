import { createHmac } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  extractMetaWebhookEvents,
  verifyMetaWebhookChallenge,
} from '@/lib/meta/webhook';

const {
  mockAfter,
  mockUpsert,
  mockUpsertSelect,
  mockUpdate,
  mockUpdateEq,
  mockFrom,
  mockTriggerN8nWebhook,
} = vi.hoisted(() => ({
  mockAfter: vi.fn(),
  mockUpsert: vi.fn(),
  mockUpsertSelect: vi.fn(),
  mockUpdate: vi.fn(),
  mockUpdateEq: vi.fn(),
  mockFrom: vi.fn(),
  mockTriggerN8nWebhook: vi.fn(),
}));

vi.mock('next/server', async (importOriginal) => {
  const actual = await importOriginal<typeof import('next/server')>();
  return {
    ...actual,
    after: mockAfter,
  };
});

vi.mock('@/lib/supabase/admin', () => ({
  createAdminSupabaseClient: () => ({
    from: mockFrom,
  }),
}));

vi.mock('@/lib/n8n/trigger', () => ({
  triggerN8nWebhook: mockTriggerN8nWebhook,
}));

import { GET, POST } from '@/app/api/webhooks/meta/route';

const BASE_ENV = {
  NEXT_PUBLIC_SUPABASE_URL: 'https://example.supabase.co',
  NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_test_key',
  NEXT_PUBLIC_APP_URL: 'https://leadway.vercel.app',
  SUPABASE_SERVICE_ROLE_KEY: 'sb_secret_service_role',
  OWNER_EMAIL: 'owner@example.com',
  TOKEN_ENCRYPTION_KEY: 'a'.repeat(64),
  N8N_WEBHOOK_BASE_URL: 'https://leadway.duckdns.org',
  N8N_WEBHOOK_SECRET: 'super-secret-webhook-key-32-chars!!',
  MEDIA_PROXY_BASE_URL: 'https://leadway.duckdns.org/media',
  MEDIA_PROXY_SECRET: 'super-secret-media-key-32-chars!!!!',
  META_APP_ID: '123456789',
  META_APP_SECRET: 'meta-test-app-secret',
  META_WEBHOOK_VERIFY_TOKEN: 'leadway-verify-secret-token',
};

function stubBaseEnv(overrides: Record<string, string> = {}) {
  for (const [k, v] of Object.entries({ ...BASE_ENV, ...overrides })) {
    vi.stubEnv(k, v);
  }
}

function signBody(body: string, secret: string): string {
  return `sha256=${createHmac('sha256', secret).update(body, 'utf8').digest('hex')}`;
}

describe('verifyMetaWebhookChallenge', () => {
  it('succeeds when mode is subscribe, token matches, and challenge is non-empty', () => {
    const result = verifyMetaWebhookChallenge({
      mode: 'subscribe',
      verifyToken: 'my-secret-verify-token',
      challenge: '1158201444',
      expectedVerifyToken: 'my-secret-verify-token',
    });

    expect(result).toEqual({ ok: true, challenge: '1158201444' });
  });

  it('returns 403 on wrong verify token', () => {
    const result = verifyMetaWebhookChallenge({
      mode: 'subscribe',
      verifyToken: 'wrong-token',
      challenge: '1158201444',
      expectedVerifyToken: 'my-secret-verify-token',
    });

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.status).toBe(403);
    }
  });

  it('returns 503 when expectedVerifyToken is empty or whitespace', () => {
    const emptyRes = verifyMetaWebhookChallenge({
      mode: 'subscribe',
      verifyToken: 'anything',
      challenge: '1158201444',
      expectedVerifyToken: '',
    });
    expect(emptyRes.ok).toBe(false);
    if (!emptyRes.ok) {
      expect(emptyRes.status).toBe(503);
    }

    const wsRes = verifyMetaWebhookChallenge({
      mode: 'subscribe',
      verifyToken: 'anything',
      challenge: '1158201444',
      expectedVerifyToken: '   ',
    });
    expect(wsRes.ok).toBe(false);
    if (!wsRes.ok) {
      expect(wsRes.status).toBe(503);
    }
  });

  it('returns 403 on wrong mode or empty challenge', () => {
    const wrongMode = verifyMetaWebhookChallenge({
      mode: 'unsubscribe',
      verifyToken: 'my-secret-verify-token',
      challenge: '1158201444',
      expectedVerifyToken: 'my-secret-verify-token',
    });
    expect(wrongMode.ok).toBe(false);
    if (!wrongMode.ok) {
      expect(wrongMode.status).toBe(403);
    }

    const emptyChallenge = verifyMetaWebhookChallenge({
      mode: 'subscribe',
      verifyToken: 'my-secret-verify-token',
      challenge: '   ',
      expectedVerifyToken: 'my-secret-verify-token',
    });
    expect(emptyChallenge.ok).toBe(false);
    if (!emptyChallenge.ok) {
      expect(emptyChallenge.status).toBe(403);
    }
  });
});

describe('extractMetaWebhookEvents', () => {
  it('extracts Facebook Page feed comment change with minimal summary and no sender PII', () => {
    const longText = 'Hello world! '.repeat(20);
    const payload = {
      object: 'page',
      entry: [
        {
          id: 'page_123',
          time: 1700000000,
          changes: [
            {
              field: 'feed',
              value: {
                item: 'comment',
                verb: 'add',
                comment_id: 'page_123_cmt_456',
                post_id: 'page_123_post_789',
                message: longText,
                from: {
                  id: 'user_secret_id',
                  name: 'Jane Doe',
                  email: 'jane@example.com',
                },
              },
            },
          ],
        },
      ],
    };

    const events = extractMetaWebhookEvents(payload);
    expect(events).toHaveLength(1);
    const ev = events[0];
    expect(ev.platform).toBe('facebook');
    expect(ev.eventType).toBe('change:feed');
    expect(ev.externalEventId).toBe('page_123_cmt_456');
    expect(ev.payloadSummary).toEqual({
      entry_id: 'page_123',
      field: 'feed',
      item: 'comment',
      verb: 'add',
      comment_id: 'page_123_cmt_456',
      post_id: 'page_123_post_789',
      media_id: null,
      text_preview: longText.trim().slice(0, 160),
    });
    expect((ev.payloadSummary.text_preview as string).length).toBeLessThanOrEqual(160);
    expect(JSON.stringify(ev.payloadSummary)).not.toContain('Jane Doe');
    expect(JSON.stringify(ev.payloadSummary)).not.toContain('jane@example.com');
    expect(JSON.stringify(ev.payloadSummary)).not.toContain('user_secret_id');
    expect(ev.rawEvent).toMatchObject({
      entryId: 'page_123',
      time: 1700000000,
      kind: 'change',
      field: 'feed',
    });
  });

  it('extracts Instagram comment change with minimal summary and no sender PII', () => {
    const payload = {
      object: 'instagram',
      entry: [
        {
          id: 'ig_biz_100',
          time: 1700000100,
          changes: [
            {
              field: 'comments',
              value: {
                id: '179999888777',
                text: 'Love this reel!',
                media: {
                  id: '178888777666',
                  media_product_type: 'REELS',
                },
                from: {
                  id: 'ig_sender_42',
                  username: 'private_handle',
                },
              },
            },
          ],
        },
      ],
    };

    const events = extractMetaWebhookEvents(payload);
    expect(events).toHaveLength(1);
    const ev = events[0];
    expect(ev.platform).toBe('instagram');
    expect(ev.eventType).toBe('change:comments');
    expect(ev.externalEventId).toBe('179999888777');
    expect(ev.payloadSummary).toEqual({
      entry_id: 'ig_biz_100',
      field: 'comments',
      item: null,
      verb: null,
      comment_id: '179999888777',
      post_id: null,
      media_id: '178888777666',
      text_preview: 'Love this reel!',
    });
    expect(JSON.stringify(ev.payloadSummary)).not.toContain('private_handle');
    expect(JSON.stringify(ev.payloadSummary)).not.toContain('ig_sender_42');
  });

  it('extracts Messenger and Instagram messaging events with deterministic fallback IDs', () => {
    const payload = {
      object: 'page',
      entry: [
        {
          id: 'page_123',
          time: 1700000200,
          messaging: [
            {
              sender: { id: 'psid_999' },
              recipient: { id: 'page_123' },
              timestamp: 1700000199000,
              message: {
                mid: 'm_abc123',
                text: 'Private DM content',
              },
            },
            {
              sender: { id: 'psid_888' },
              recipient: { id: 'page_123' },
              timestamp: 1700000200000,
              read: { watermark: 1700000199500 },
            },
          ],
        },
      ],
    };

    const first = extractMetaWebhookEvents(payload);
    const second = extractMetaWebhookEvents(payload);
    expect(first).toHaveLength(2);

    expect(first[0].platform).toBe('facebook');
    expect(first[0].eventType).toBe('messaging');
    expect(first[0].externalEventId).toBe('m_abc123');
    expect(first[0].payloadSummary).toEqual({
      entry_id: 'page_123',
      mid: 'm_abc123',
      has_text: true,
      timestamp: 1700000199000,
    });
    expect(JSON.stringify(first[0].payloadSummary)).not.toContain('psid_999');
    expect(JSON.stringify(first[0].payloadSummary)).not.toContain('Private DM content');

    expect(first[1].externalEventId).toMatch(/^page_123:msg:[0-9a-f]{24}$/);
    expect(first[1].externalEventId).toBe(second[1].externalEventId);
    expect(first[1].payloadSummary).toEqual({
      entry_id: 'page_123',
      mid: null,
      has_text: false,
      timestamp: 1700000200000,
    });

    const igMsgEvents = extractMetaWebhookEvents({
      object: 'instagram',
      entry: [
        {
          id: 'ig_biz_100',
          time: 1700000250,
          messaging: [
            {
              sender: { id: 'ig_user_77' },
              recipient: { id: 'ig_biz_100' },
              timestamp: 1700000249000,
              message: { mid: 'ig_mid_1', text: 'Hey IG!' },
            },
          ],
        },
      ],
    });
    expect(igMsgEvents).toHaveLength(1);
    expect(igMsgEvents[0].platform).toBe('instagram');
    expect(igMsgEvents[0].eventType).toBe('messaging');
    expect(igMsgEvents[0].externalEventId).toBe('ig_mid_1');
    expect(igMsgEvents[0].payloadSummary).toEqual({
      entry_id: 'ig_biz_100',
      mid: 'ig_mid_1',
      has_text: true,
      timestamp: 1700000249000,
    });
    expect(JSON.stringify(igMsgEvents[0].payloadSummary)).not.toContain('ig_user_77');
    expect(JSON.stringify(igMsgEvents[0].payloadSummary)).not.toContain('Hey IG!');
  });

  it('generates deterministic fallback IDs for changes without comment_id or id', () => {
    const payload = {
      object: 'page',
      entry: [
        {
          id: 'page_555',
          time: 1700000300,
          changes: [
            {
              field: 'feed',
              value: { item: 'reaction', verb: 'add', reaction_type: 'like' },
            },
          ],
        },
      ],
    };

    const a = extractMetaWebhookEvents(payload);
    const b = extractMetaWebhookEvents(payload);
    expect(a).toHaveLength(1);
    expect(a[0].externalEventId).toMatch(/^page_555:feed:[0-9a-f]{24}$/);
    expect(a[0].externalEventId).toBe(b[0].externalEventId);
  });

  it('produces distinct externalEventIds for add, edited, remove, and reaction on the same comment_id while keeping duplicate add deliveries identical', () => {
    const makePayload = (value: Record<string, unknown>) => ({
      object: 'page',
      entry: [
        {
          id: 'page_123',
          time: 1700000400,
          changes: [{ field: 'feed', value }],
        },
      ],
    });

    const addFirst = extractMetaWebhookEvents(
      makePayload({
        item: 'comment',
        verb: 'add',
        comment_id: 'cmt_shared_1',
        message: 'Original text',
      }),
    );
    const addRetry = extractMetaWebhookEvents(
      makePayload({
        item: 'comment',
        verb: 'add',
        comment_id: 'cmt_shared_1',
        message: 'Original text',
      }),
    );
    const edited = extractMetaWebhookEvents(
      makePayload({
        item: 'comment',
        verb: 'edited',
        comment_id: 'cmt_shared_1',
        message: 'Edited text',
      }),
    );
    const removed = extractMetaWebhookEvents(
      makePayload({
        item: 'comment',
        verb: 'remove',
        comment_id: 'cmt_shared_1',
      }),
    );
    const reaction = extractMetaWebhookEvents(
      makePayload({
        item: 'reaction',
        verb: 'add',
        comment_id: 'cmt_shared_1',
        reaction_type: 'like',
      }),
    );

    expect(addFirst[0].externalEventId).toBe('cmt_shared_1');
    expect(addRetry[0].externalEventId).toBe('cmt_shared_1');

    expect(edited[0].externalEventId).toMatch(/^cmt_shared_1:comment:edited:[0-9a-f]{24}$/);
    expect(removed[0].externalEventId).toMatch(/^cmt_shared_1:comment:remove:[0-9a-f]{24}$/);
    expect(reaction[0].externalEventId).toMatch(/^cmt_shared_1:reaction:add:[0-9a-f]{24}$/);

    const ids = new Set([
      addFirst[0].externalEventId,
      edited[0].externalEventId,
      removed[0].externalEventId,
      reaction[0].externalEventId,
    ]);
    expect(ids.size).toBe(4);
  });

  it('ignores unknown object types and malformed payloads cleanly', () => {
    expect(extractMetaWebhookEvents({ object: 'whatsapp_business_account', entry: [{ id: '1' }] })).toEqual([]);
    expect(extractMetaWebhookEvents({ object: 'user', entry: [] })).toEqual([]);
    expect(extractMetaWebhookEvents(null)).toEqual([]);
    expect(extractMetaWebhookEvents('not-an-object')).toEqual([]);
    expect(extractMetaWebhookEvents({ object: 'page' })).toEqual([]);
  });
});

describe('/api/webhooks/meta route handler', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.clearAllMocks();
  });

  it('GET returns plain-text challenge on valid verification and rejects invalid/unconfigured requests', async () => {
    stubBaseEnv();

    const okReq = new Request(
      'https://leadway.vercel.app/api/webhooks/meta?hub.mode=subscribe&hub.verify_token=leadway-verify-secret-token&hub.challenge=challenge_xyz',
    );
    const okRes = await GET(okReq);
    expect(okRes.status).toBe(200);
    expect(okRes.headers.get('content-type')).toContain('text/plain');
    expect(okRes.headers.get('x-content-type-options')).toBe('nosniff');
    expect(await okRes.text()).toBe('challenge_xyz');

    const badReq = new Request(
      'https://leadway.vercel.app/api/webhooks/meta?hub.mode=subscribe&hub.verify_token=nope&hub.challenge=challenge_xyz',
    );
    const badRes = await GET(badReq);
    expect(badRes.status).toBe(403);

    stubBaseEnv({ META_WEBHOOK_VERIFY_TOKEN: '' });
    const unconfiguredRes = await GET(okReq);
    expect(unconfiguredRes.status).toBe(503);
  });

  it('POST rejects invalid signature with 401 and invalid JSON with 400', async () => {
    stubBaseEnv();

    const badSigReq = new Request('https://leadway.vercel.app/api/webhooks/meta', {
      method: 'POST',
      headers: { 'x-hub-signature-256': 'sha256=' + '0'.repeat(64) },
      body: JSON.stringify({ object: 'page', entry: [] }),
    });
    const badSigRes = await POST(badSigReq);
    expect(badSigRes.status).toBe(401);

    stubBaseEnv({ META_APP_SECRET: '' });
    const missingSecretRes = await POST(
      new Request('https://leadway.vercel.app/api/webhooks/meta', {
        method: 'POST',
        headers: { 'x-hub-signature-256': signBody('{}', '') },
        body: '{}',
      }),
    );
    expect(missingSecretRes.status).toBe(401);
    stubBaseEnv();

    const invalidJsonBody = '{not valid json';
    const invalidJsonReq = new Request('https://leadway.vercel.app/api/webhooks/meta', {
      method: 'POST',
      headers: { 'x-hub-signature-256': signBody(invalidJsonBody, BASE_ENV.META_APP_SECRET) },
      body: invalidJsonBody,
    });
    const invalidJsonRes = await POST(invalidJsonReq);
    expect(invalidJsonRes.status).toBe(400);
  });

  it('POST rejects payloads larger than 1 MB with 413 before verifying signature', async () => {
    stubBaseEnv();

    const oversizedBody = 'x'.repeat(1024 * 1024 + 1);
    const req = new Request('https://leadway.vercel.app/api/webhooks/meta', {
      method: 'POST',
      headers: { 'x-hub-signature-256': 'sha256=' + '0'.repeat(64) },
      body: oversizedBody,
    });

    const res = await POST(req);
    expect(res.status).toBe(413);
    expect(await res.json()).toEqual({ error: 'Payload too large' });
    expect(mockFrom).not.toHaveBeenCalled();
  });

  it('POST performs a single batched upsert, forwards newly inserted events non-blockingly via after(), and marks failed forwards as failed', async () => {
    stubBaseEnv();

    const scheduledTasks: Array<() => Promise<void> | void> = [];
    mockAfter.mockImplementation((fn: () => Promise<void> | void) => {
      scheduledTasks.push(fn);
    });

    mockUpsertSelect.mockResolvedValueOnce({
      data: [{ id: 'evt-uuid-1', platform: 'facebook', external_event_id: 'cmt_1' }],
      error: null,
    });
    mockUpsert.mockReturnValue({
      select: mockUpsertSelect,
    });

    mockUpdateEq.mockResolvedValue({ error: null });
    mockUpdate.mockReturnValue({
      eq: mockUpdateEq,
    });

    mockFrom.mockReturnValue({
      upsert: mockUpsert,
      update: mockUpdate,
    });

    mockTriggerN8nWebhook.mockResolvedValue({ ok: false, error: 'n8n unreachable' });

    const body = JSON.stringify({
      object: 'page',
      entry: [
        {
          id: 'page_1',
          time: 1700000000,
          changes: [
            { field: 'feed', value: { item: 'comment', verb: 'add', comment_id: 'cmt_1', message: 'Hi' } },
            { field: 'feed', value: { item: 'comment', verb: 'add', comment_id: 'cmt_1', message: 'Hi' } },
            { field: 'feed', value: { item: 'comment', verb: 'add', comment_id: 'cmt_dup', message: 'Dup' } },
          ],
        },
      ],
    });

    const req = new Request('https://leadway.vercel.app/api/webhooks/meta', {
      method: 'POST',
      headers: { 'x-hub-signature-256': signBody(body, BASE_ENV.META_APP_SECRET) },
      body,
    });

    const res = await POST(req);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, received: 3, accepted: 1 });

    // Single batched upsert with in-memory deduplicated rows (cmt_1 + cmt_dup)
    expect(mockUpsert).toHaveBeenCalledTimes(1);
    expect(mockUpsert).toHaveBeenCalledWith(
      [
        expect.objectContaining({ platform: 'facebook', external_event_id: 'cmt_1', processing_status: 'received' }),
        expect.objectContaining({ platform: 'facebook', external_event_id: 'cmt_dup', processing_status: 'received' }),
      ],
      { onConflict: 'platform,external_event_id', ignoreDuplicates: true },
    );
    expect(mockUpsertSelect).toHaveBeenCalledWith('id, platform, external_event_id');

    // Forwarding was deferred to after(), not awaited before returning 200
    expect(mockAfter).toHaveBeenCalledTimes(1);
    expect(scheduledTasks).toHaveLength(1);
    expect(mockTriggerN8nWebhook).not.toHaveBeenCalled();

    // Execute deferred background task
    await scheduledTasks[0]();

    expect(mockTriggerN8nWebhook).toHaveBeenCalledTimes(1);
    expect(mockTriggerN8nWebhook).toHaveBeenCalledWith(
      '/webhook/leadway-inbox-webhook',
      expect.objectContaining({
        webhookEventId: 'evt-uuid-1',
        platform: 'facebook',
        eventType: 'change:feed',
        event: expect.objectContaining({
          entryId: 'page_1',
          kind: 'change',
          field: 'feed',
        }),
      }),
    );

    // Failed forward updates webhook_events row to failed
    expect(mockUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        processing_status: 'failed',
        error_message: 'n8n unreachable',
        processed_at: expect.any(String),
      }),
    );
    expect(mockUpdateEq).toHaveBeenCalledWith('id', 'evt-uuid-1');
  });

  it('POST falls back gracefully when after() throws outside a request scope and marks thrown forward errors as failed', async () => {
    stubBaseEnv();

    mockAfter.mockImplementation(() => {
      throw new Error('`after` was called outside a request scope.');
    });

    mockUpsertSelect.mockResolvedValueOnce({
      data: [{ id: 'evt-uuid-2', platform: 'facebook', external_event_id: 'cmt_2' }],
      error: null,
    });
    mockUpsert.mockReturnValue({
      select: mockUpsertSelect,
    });

    mockUpdateEq.mockResolvedValue({ error: null });
    mockUpdate.mockReturnValue({
      eq: mockUpdateEq,
    });

    mockFrom.mockReturnValue({
      upsert: mockUpsert,
      update: mockUpdate,
    });

    mockTriggerN8nWebhook.mockRejectedValueOnce(new Error('network exploded'));

    const body = JSON.stringify({
      object: 'page',
      entry: [
        {
          id: 'page_1',
          time: 1700000000,
          changes: [
            { field: 'feed', value: { item: 'comment', verb: 'add', comment_id: 'cmt_2', message: 'Boom' } },
          ],
        },
      ],
    });

    const req = new Request('https://leadway.vercel.app/api/webhooks/meta', {
      method: 'POST',
      headers: { 'x-hub-signature-256': signBody(body, BASE_ENV.META_APP_SECRET) },
      body,
    });

    const res = await POST(req);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, received: 1, accepted: 1 });

    // Allow microtasks from fallback void fn() to settle
    await vi.waitFor(() => {
      expect(mockUpdateEq).toHaveBeenCalledWith('id', 'evt-uuid-2');
    });

    expect(mockUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        processing_status: 'failed',
        error_message: 'network exploded',
        processed_at: expect.any(String),
      }),
    );
  });
});
