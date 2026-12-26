import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Server } from 'node:http';
import { encryptToken } from '@/lib/security/crypto';
import { signN8nWebhook } from '@/lib/security/hmac';
import { syncUnifiedInbox } from '../vps/media-proxy/inbox-sync.mjs';
import { sendInboxReply } from '../vps/media-proxy/inbox-reply.mjs';
import { processMetaInboxWebhook } from '../vps/media-proxy/inbox-webhook.mjs';
import { createMediaProxyServer } from '../vps/media-proxy/server.mjs';

const PROXY_SECRET = 'shared-media-proxy-secret-32-chars!!';
const WEBHOOK_SECRET = 'shared-n8n-webhook-secret-32-chars!!';
const KEY_HEX = '0123456789abcdef'.repeat(4);

const BASE_ENV = {
  SUPABASE_URL: 'https://proj.supabase.co',
  SUPABASE_SERVICE_ROLE_KEY: 'srv-key',
  TOKEN_ENCRYPTION_KEY: KEY_HEX,
  GOOGLE_CLIENT_ID: 'google-cid',
  GOOGLE_CLIENT_SECRET: 'google-csecret',
  META_GRAPH_API_VERSION: 'v25.0',
};

type StoredConversation = Record<string, unknown> & {
  id: string;
  social_account_id: string;
  platform_conversation_id: string;
  last_message_at: string | null;
  read_status: boolean;
};

type StoredMessage = Record<string, unknown> & {
  id: string;
  conversation_id: string;
  platform_message_id: string;
};

function createSupabaseMock(seed?: {
  accounts?: Array<Record<string, unknown>>;
  tokens?: Record<string, { access: string; refresh?: string | null }>;
  postPlatforms?: Record<string, Array<{ published_post_id: string | null; published_url: string | null }>>;
  conversations?: StoredConversation[];
  messages?: StoredMessage[];
  webhookEvents?: Record<string, Record<string, unknown>>;
}) {
  const accounts = seed?.accounts ?? [];
  const tokens = seed?.tokens ?? {};
  const postPlatforms = seed?.postPlatforms ?? {};
  const conversations: StoredConversation[] = [...(seed?.conversations ?? [])];
  const messages: StoredMessage[] = [...(seed?.messages ?? [])];
  const webhookEvents: Record<string, Record<string, unknown>> = { ...(seed?.webhookEvents ?? {}) };

  let convSeq = 1;
  let msgSeq = 1;

  const handleSupabase = async (urlStr: string, init?: RequestInit): Promise<Response | null> => {
    if (!urlStr.startsWith(BASE_ENV.SUPABASE_URL)) return null;
    const url = new URL(urlStr);
    const method = (init?.method ?? 'GET').toUpperCase();

    if (url.pathname === '/rest/v1/rpc/get_social_account_token') {
      const body = JSON.parse(String(init?.body ?? '{}')) as { p_social_account_id: string };
      const tok = tokens[body.p_social_account_id];
      if (!tok) return new Response(JSON.stringify([]), { status: 200 });
      return new Response(
        JSON.stringify([
          {
            encrypted_access_token: encryptToken(tok.access, KEY_HEX),
            encrypted_refresh_token: tok.refresh ? encryptToken(tok.refresh, KEY_HEX) : null,
          },
        ]),
        { status: 200 },
      );
    }

    if (url.pathname === '/rest/v1/rpc/upsert_social_account_token') {
      return new Response('', { status: 200 });
    }

    if (url.pathname === '/rest/v1/social_accounts') {
      if (method === 'PATCH') return new Response('', { status: 200 });
      let rows = [...accounts];
      const idFilter = url.searchParams.get('id');
      if (idFilter?.startsWith('eq.')) {
        rows = rows.filter((r) => r.id === idFilter.slice(3));
      }
      const platformFilter = url.searchParams.get('platform');
      if (platformFilter?.startsWith('eq.')) {
        rows = rows.filter((r) => r.platform === platformFilter.slice(3));
      } else if (platformFilter?.startsWith('in.(') && platformFilter.endsWith(')')) {
        const set = new Set(platformFilter.slice(4, -1).split(','));
        rows = rows.filter((r) => set.has(String(r.platform)));
      }
      const platformAccountIdFilter = url.searchParams.get('platform_account_id');
      if (platformAccountIdFilter?.startsWith('eq.')) {
        rows = rows.filter((r) => r.platform_account_id === platformAccountIdFilter.slice(3));
      }
      const statusFilter = url.searchParams.get('connection_status');
      if (statusFilter?.startsWith('in.(') && statusFilter.endsWith(')')) {
        const set = new Set(statusFilter.slice(4, -1).split(','));
        rows = rows.filter((r) => set.has(String(r.connection_status ?? 'connected')));
      }
      return new Response(JSON.stringify(rows), { status: 200 });
    }

    if (url.pathname === '/rest/v1/post_platforms') {
      const accFilter = url.searchParams.get('social_account_id') ?? '';
      const accId = accFilter.startsWith('eq.') ? accFilter.slice(3) : '';
      return new Response(JSON.stringify(postPlatforms[accId] ?? []), { status: 200 });
    }

    if (url.pathname === '/rest/v1/conversations') {
      if (method === 'GET') {
        let rows = [...conversations];
        const idEq = url.searchParams.get('id');
        if (idEq?.startsWith('eq.')) rows = rows.filter((r) => r.id === idEq.slice(3));
        const userEq = url.searchParams.get('user_id');
        if (userEq?.startsWith('eq.')) rows = rows.filter((r) => r.user_id === userEq.slice(3));
        const accEq = url.searchParams.get('social_account_id');
        if (accEq?.startsWith('eq.')) rows = rows.filter((r) => r.social_account_id === accEq.slice(3));
        const pConvEq = url.searchParams.get('platform_conversation_id');
        if (pConvEq?.startsWith('eq.')) {
          rows = rows.filter((r) => r.platform_conversation_id === pConvEq.slice(3));
        }
        return new Response(JSON.stringify(rows), { status: 200 });
      }
      if (method === 'POST') {
        const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
        const idx = conversations.findIndex(
          (c) =>
            c.social_account_id === body.social_account_id &&
            c.platform_conversation_id === body.platform_conversation_id,
        );
        if (idx >= 0) {
          conversations[idx] = { ...conversations[idx], ...body } as StoredConversation;
          return new Response(JSON.stringify([conversations[idx]]), { status: 200 });
        }
        const created: StoredConversation = {
          id: `conv-${convSeq++}`,
          ...body,
        } as StoredConversation;
        conversations.push(created);
        return new Response(JSON.stringify([created]), { status: 201 });
      }
      if (method === 'PATCH') {
        const idEq = url.searchParams.get('id');
        const id = idEq?.startsWith('eq.') ? idEq.slice(3) : '';
        const patch = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
        const idx = conversations.findIndex((c) => c.id === id);
        if (idx >= 0) {
          conversations[idx] = { ...conversations[idx], ...patch } as StoredConversation;
          return new Response(JSON.stringify([conversations[idx]]), { status: 200 });
        }
        return new Response(JSON.stringify([]), { status: 200 });
      }
    }

    if (url.pathname === '/rest/v1/messages' && method === 'POST') {
      const parsed = JSON.parse(String(init?.body ?? '[]')) as
        | Record<string, unknown>
        | Array<Record<string, unknown>>;
      const items = Array.isArray(parsed) ? parsed : [parsed];
      const saved: StoredMessage[] = [];
      for (const item of items) {
        const idx = messages.findIndex(
          (m) =>
            m.conversation_id === item.conversation_id &&
            m.platform_message_id === item.platform_message_id,
        );
        if (idx >= 0) {
          messages[idx] = { ...messages[idx], ...item } as StoredMessage;
          saved.push(messages[idx]);
        } else {
          const created: StoredMessage = {
            id: `msg-${msgSeq++}`,
            ...item,
          } as StoredMessage;
          messages.push(created);
          saved.push(created);
        }
      }
      return new Response(JSON.stringify(saved), { status: 201 });
    }

    if (url.pathname === '/rest/v1/webhook_events' && method === 'PATCH') {
      const idEq = url.searchParams.get('id');
      const id = idEq?.startsWith('eq.') ? idEq.slice(3) : '';
      const patch = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
      webhookEvents[id] = { ...(webhookEvents[id] ?? { id }), ...patch };
      return new Response(JSON.stringify([webhookEvents[id]]), { status: 200 });
    }

    return new Response(`Unhandled Supabase route: ${method} ${url.pathname}`, { status: 404 });
  };

  return { handleSupabase, conversations, messages, webhookEvents };
}

describe('syncUnifiedInbox', () => {
  it('syncs YouTube comment threads (inbound + outbound), sets is_answered, and preserves read_status=true when no newer inbound message arrived', async () => {
    const sb = createSupabaseMock({
      accounts: [
        {
          id: 'yt-acc-1',
          user_id: 'user-1',
          platform: 'youtube',
          platform_account_id: 'UC_CHANNEL_1',
          account_name: 'Leadway YT',
          username: '@leadway',
          permissions: ['https://www.googleapis.com/auth/youtube.force-ssl'],
          capabilities: {},
          connection_status: 'connected',
        },
      ],
      tokens: {
        'yt-acc-1': { access: 'yt-access-tok', refresh: 'yt-refresh-tok' },
      },
      conversations: [
        {
          id: 'conv-existing-1',
          user_id: 'user-1',
          platform: 'youtube',
          social_account_id: 'yt-acc-1',
          platform_conversation_id: 'yt_top_1',
          last_message_at: '2026-12-26T10:00:00.000Z',
          read_status: true,
        },
      ],
    });

    const fakeFetch: typeof fetch = (async (url: string | URL | Request, init?: RequestInit) => {
      const u = String(url);
      const sbRes = await sb.handleSupabase(u, init);
      if (sbRes) return sbRes;

      if (u.startsWith('https://youtube.googleapis.com/youtube/v3/commentThreads')) {
        expect(u).toContain('allThreadsRelatedToChannelId=UC_CHANNEL_1');
        return new Response(
          JSON.stringify({
            items: [
              {
                id: 'yt_top_1',
                snippet: {
                  videoId: 'vid_abc',
                  canReply: true,
                  topLevelComment: {
                    id: 'yt_top_1',
                    snippet: {
                      authorDisplayName: 'Alice Viewer',
                      authorChannelId: { value: 'UC_ALICE' },
                      textOriginal: 'Great tutorial!',
                      publishedAt: '2026-12-26T09:00:00.000Z',
                    },
                  },
                },
                replies: {
                  comments: [
                    {
                      id: 'yt_rep_1',
                      snippet: {
                        authorDisplayName: 'Leadway YT',
                        authorChannelId: { value: 'UC_CHANNEL_1' },
                        textOriginal: 'Thanks Alice!',
                        publishedAt: '2026-12-26T10:00:00.000Z',
                      },
                    },
                  ],
                },
              },
              {
                id: 'yt_top_2',
                snippet: {
                  videoId: 'vid_xyz',
                  canReply: false,
                  topLevelComment: {
                    id: 'yt_top_2',
                    snippet: {
                      authorDisplayName: 'Bob Fan',
                      authorChannelId: { value: 'UC_BOB' },
                      textOriginal: 'Question here',
                      publishedAt: '2026-12-26T11:00:00.000Z',
                    },
                  },
                },
              },
            ],
          }),
          { status: 200 },
        );
      }

      return new Response('Not found', { status: 404 });
    }) as typeof fetch;

    const result = await syncUnifiedInbox({ env: BASE_ENV, fetchImpl: fakeFetch });

    expect(result).toEqual({
      ok: true,
      syncedAccounts: 1,
      upsertedConversations: 2,
      upsertedMessages: 3,
      warnings: [],
    });

    const conv1 = sb.conversations.find((c) => c.platform_conversation_id === 'yt_top_1');
    expect(conv1).toMatchObject({
      read_status: true,
      is_answered: true,
      can_reply: true,
      limitation_note: null,
      associated_post_id: 'vid_abc',
      associated_post_url: 'https://www.youtube.com/watch?v=vid_abc',
    });

    const conv2 = sb.conversations.find((c) => c.platform_conversation_id === 'yt_top_2');
    expect(conv2).toMatchObject({
      read_status: false,
      is_answered: false,
      can_reply: false,
      limitation_note: 'Replies are disabled on this YouTube thread.',
    });

    expect(sb.messages).toHaveLength(3);
    expect(sb.messages.find((m) => m.platform_message_id === 'yt_top_1')?.direction).toBe('inbound');
    expect(sb.messages.find((m) => m.platform_message_id === 'yt_rep_1')?.direction).toBe('outbound');
  });

  it('preserves read_status=true on existing inbound thread when timestamp is unchanged and flips to false when a newer inbound arrives', async () => {
    const sb = createSupabaseMock({
      accounts: [
        {
          id: 'yt-acc-1',
          user_id: 'user-1',
          platform: 'youtube',
          platform_account_id: 'UC_CHANNEL_1',
          account_name: 'Leadway YT',
          permissions: ['https://www.googleapis.com/auth/youtube.force-ssl'],
          capabilities: {},
          connection_status: 'connected',
        },
      ],
      tokens: { 'yt-acc-1': { access: 'yt-tok' } },
      conversations: [
        {
          id: 'conv-same-ts',
          user_id: 'user-1',
          platform: 'youtube',
          social_account_id: 'yt-acc-1',
          platform_conversation_id: 'yt_same',
          last_message_at: '2026-12-26T10:00:00.000Z',
          read_status: true,
        },
        {
          id: 'conv-newer-in',
          user_id: 'user-1',
          platform: 'youtube',
          social_account_id: 'yt-acc-1',
          platform_conversation_id: 'yt_newer',
          last_message_at: '2026-12-26T10:00:00.000Z',
          read_status: true,
        },
      ],
    });

    const fakeFetch: typeof fetch = (async (url: string | URL | Request, init?: RequestInit) => {
      const u = String(url);
      const sbRes = await sb.handleSupabase(u, init);
      if (sbRes) return sbRes;
      if (u.startsWith('https://youtube.googleapis.com/youtube/v3/commentThreads')) {
        return new Response(
          JSON.stringify({
            items: [
              {
                id: 'yt_same',
                snippet: {
                  videoId: 'v1',
                  canReply: true,
                  topLevelComment: {
                    id: 'yt_same',
                    snippet: {
                      authorDisplayName: 'Viewer A',
                      authorChannelId: { value: 'UC_A' },
                      textOriginal: 'Already read',
                      publishedAt: '2026-12-26T10:00:00.000Z',
                    },
                  },
                },
              },
              {
                id: 'yt_newer',
                snippet: {
                  videoId: 'v1',
                  canReply: true,
                  topLevelComment: {
                    id: 'yt_newer',
                    snippet: {
                      authorDisplayName: 'Viewer B',
                      authorChannelId: { value: 'UC_B' },
                      textOriginal: 'Initial',
                      publishedAt: '2026-12-26T10:00:00.000Z',
                    },
                  },
                },
                replies: {
                  comments: [
                    {
                      id: 'yt_newer_r1',
                      snippet: {
                        authorDisplayName: 'Viewer B',
                        authorChannelId: { value: 'UC_B' },
                        textOriginal: 'Follow up question!',
                        publishedAt: '2026-12-26T11:30:00.000Z',
                      },
                    },
                  ],
                },
              },
            ],
          }),
          { status: 200 },
        );
      }
      return new Response('Not found', { status: 404 });
    }) as typeof fetch;

    await syncUnifiedInbox({ env: BASE_ENV, fetchImpl: fakeFetch });

    expect(sb.conversations.find((c) => c.platform_conversation_id === 'yt_same')?.read_status).toBe(true);
    expect(sb.conversations.find((c) => c.platform_conversation_id === 'yt_newer')?.read_status).toBe(false);
  });

  it('syncs Facebook comments and gracefully warns on Meta permission error without aborting other accounts', async () => {
    const sb = createSupabaseMock({
      accounts: [
        {
          id: 'fb-acc-perm',
          user_id: 'user-1',
          platform: 'facebook',
          platform_account_id: 'page_restricted',
          account_name: 'Restricted Page',
          username: null,
          permissions: ['pages_manage_posts'],
          capabilities: { comments_reply: true },
          connection_status: 'connected',
        },
        {
          id: 'fb-acc-ok',
          user_id: 'user-1',
          platform: 'facebook',
          platform_account_id: 'page_ok',
          account_name: 'Open Page',
          username: null,
          permissions: ['pages_read_user_content', 'pages_manage_engagement'],
          capabilities: { comments_reply: true },
          connection_status: 'connected',
        },
      ],
      tokens: {
        'fb-acc-perm': { access: 'fb-tok-restricted' },
        'fb-acc-ok': { access: 'fb-tok-ok' },
      },
      postPlatforms: {
        'fb-acc-perm': [
          { published_post_id: 'page_restricted_p1', published_url: 'https://www.facebook.com/page_restricted_p1' },
          { published_post_id: 'page_restricted_p2', published_url: 'https://www.facebook.com/page_restricted_p2' },
        ],
        'fb-acc-ok': [
          { published_post_id: 'page_ok_p1', published_url: 'https://www.facebook.com/page_ok_p1' },
        ],
      },
    });

    let restrictedCalls = 0;

    const fakeFetch: typeof fetch = (async (url: string | URL | Request, init?: RequestInit) => {
      const u = String(url);
      const sbRes = await sb.handleSupabase(u, init);
      if (sbRes) return sbRes;

      if (u.includes('/page_restricted_p')) {
        restrictedCalls += 1;
        return new Response(
          JSON.stringify({
            error: {
              code: 200,
              message: 'Requires pages_read_user_content permission',
            },
          }),
          { status: 403 },
        );
      }

      if (u.includes('/page_ok_p1/comments')) {
        return new Response(
          JSON.stringify({
            data: [
              {
                id: 'fb_c_1',
                from: { id: 'fb_user_9', name: 'Sara' },
                message: 'Love this post!',
                created_time: '2026-12-26T12:00:00+0000',
                comments: {
                  data: [
                    {
                      id: 'fb_c_1_r1',
                      from: { id: 'page_ok', name: 'Open Page' },
                      message: 'Thank you Sara!',
                      created_time: '2026-12-26T12:05:00+0000',
                    },
                  ],
                },
              },
            ],
          }),
          { status: 200 },
        );
      }

      return new Response('Not found', { status: 404 });
    }) as typeof fetch;

    const result = await syncUnifiedInbox({ env: BASE_ENV, fetchImpl: fakeFetch });

    expect(result.ok).toBe(true);
    expect(restrictedCalls).toBe(1);
    expect(result.warnings.length).toBe(1);
    expect(result.warnings[0]).toMatch(/pages_read_user_content/i);
    expect(result.upsertedConversations).toBe(1);
    expect(result.upsertedMessages).toBe(2);
    expect(sb.conversations[0]).toMatchObject({
      platform: 'facebook',
      platform_conversation_id: 'fb_c_1',
      conversation_type: 'comment',
      is_answered: true,
      can_reply: true,
    });
  });

  it('syncs Instagram comments and nested replies with outbound direction matching account username', async () => {
    const sb = createSupabaseMock({
      accounts: [
        {
          id: 'ig-acc-1',
          user_id: 'user-1',
          platform: 'instagram',
          platform_account_id: 'ig_user_777',
          account_name: 'Leadway IG',
          username: '@leadway_official',
          permissions: ['instagram_basic', 'instagram_manage_comments'],
          capabilities: { comments_reply: true },
          connection_status: 'connected',
        },
      ],
      tokens: {
        'ig-acc-1': { access: 'ig-user-tok' },
      },
    });

    const fakeFetch: typeof fetch = (async (url: string | URL | Request, init?: RequestInit) => {
      const u = String(url);
      const sbRes = await sb.handleSupabase(u, init);
      if (sbRes) return sbRes;

      if (u.includes('/ig_user_777/media?fields=id,permalink')) {
        return new Response(
          JSON.stringify({
            data: [{ id: 'ig_media_1', permalink: 'https://www.instagram.com/p/IG1/' }],
          }),
          { status: 200 },
        );
      }

      if (u.includes('/ig_media_1/comments?')) {
        return new Response(
          JSON.stringify({
            data: [
              {
                id: 'ig_c_1',
                username: 'maya_creator',
                text: 'What camera did you use?',
                timestamp: '2026-12-26T13:00:00+0000',
                replies: {
                  data: [
                    {
                      id: 'ig_c_1_r1',
                      username: 'leadway_official',
                      text: 'Sony FX3!',
                      timestamp: '2026-12-26T13:10:00+0000',
                    },
                  ],
                },
              },
            ],
          }),
          { status: 200 },
        );
      }

      return new Response('Not found', { status: 404 });
    }) as typeof fetch;

    const result = await syncUnifiedInbox({
      platform: 'instagram',
      env: BASE_ENV,
      fetchImpl: fakeFetch,
    });

    expect(result).toEqual({
      ok: true,
      syncedAccounts: 1,
      upsertedConversations: 1,
      upsertedMessages: 2,
      warnings: [],
    });

    expect(sb.conversations[0]).toMatchObject({
      platform: 'instagram',
      platform_conversation_id: 'ig_c_1',
      associated_post_id: 'ig_media_1',
      associated_post_url: 'https://www.instagram.com/p/IG1/',
      is_answered: true,
    });
    expect(sb.messages.find((m) => m.platform_message_id === 'ig_c_1')?.direction).toBe('inbound');
    expect(sb.messages.find((m) => m.platform_message_id === 'ig_c_1_r1')?.direction).toBe('outbound');
  });
});

describe('sendInboxReply', () => {
  it('sends YouTube comment reply via comments.insert and persists outbound message', async () => {
    const sb = createSupabaseMock({
      accounts: [
        {
          id: 'yt-acc-1',
          user_id: 'user-1',
          platform: 'youtube',
          platform_account_id: 'UC_CHANNEL_1',
          account_name: 'Leadway YT',
          capabilities: {},
          connection_status: 'connected',
        },
      ],
      tokens: { 'yt-acc-1': { access: 'yt-tok' } },
      conversations: [
        {
          id: 'conv-yt-1',
          user_id: 'user-1',
          platform: 'youtube',
          social_account_id: 'yt-acc-1',
          platform_conversation_id: 'yt_parent_123',
          conversation_type: 'comment',
          can_reply: true,
          limitation_note: null,
          last_message_at: '2026-12-26T09:00:00.000Z',
          read_status: false,
          is_answered: false,
        },
      ],
    });

    let ytBody: Record<string, unknown> | null = null;
    const fakeFetch: typeof fetch = (async (url: string | URL | Request, init?: RequestInit) => {
      const u = String(url);
      const sbRes = await sb.handleSupabase(u, init);
      if (sbRes) return sbRes;

      if (u === 'https://youtube.googleapis.com/youtube/v3/comments?part=snippet') {
        expect(init?.method).toBe('POST');
        ytBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
        return new Response(JSON.stringify({ id: 'yt_reply_999' }), { status: 200 });
      }
      return new Response('Not found', { status: 404 });
    }) as typeof fetch;

    const res = await sendInboxReply({
      conversationId: 'conv-yt-1',
      userId: 'user-1',
      messageText: '  Thanks for watching!  ',
      env: BASE_ENV,
      fetchImpl: fakeFetch,
    });

    expect(ytBody).toEqual({
      snippet: { parentId: 'yt_parent_123', textOriginal: 'Thanks for watching!' },
    });
    expect(res.ok).toBe(true);
    expect(res.platformMessageId).toBe('yt_reply_999');
    expect(sb.conversations[0]).toMatchObject({ is_answered: true, read_status: true });
    expect(sb.messages[0]).toMatchObject({
      direction: 'outbound',
      message_text: 'Thanks for watching!',
      platform_message_id: 'yt_reply_999',
    });
  });

  it('sends Facebook comment reply via /{id}/comments form-urlencoded', async () => {
    const sb = createSupabaseMock({
      accounts: [
        {
          id: 'fb-acc-1',
          user_id: 'user-1',
          platform: 'facebook',
          platform_account_id: 'page_123',
          account_name: 'Leadway Page',
          capabilities: { comments_reply: true },
          connection_status: 'connected',
        },
      ],
      tokens: { 'fb-acc-1': { access: 'fb-page-tok' } },
      conversations: [
        {
          id: 'conv-fb-1',
          user_id: 'user-1',
          platform: 'facebook',
          social_account_id: 'fb-acc-1',
          platform_conversation_id: 'fb_comment_55',
          conversation_type: 'comment',
          can_reply: true,
          limitation_note: null,
          last_message_at: '2026-12-26T09:00:00.000Z',
          read_status: false,
          is_answered: false,
        },
      ],
    });

    let capturedType = '';
    let capturedParams = new URLSearchParams();
    const fakeFetch: typeof fetch = (async (url: string | URL | Request, init?: RequestInit) => {
      const u = String(url);
      const sbRes = await sb.handleSupabase(u, init);
      if (sbRes) return sbRes;

      if (u === 'https://graph.facebook.com/v25.0/fb_comment_55/comments') {
        capturedType = String((init?.headers as Record<string, string>)?.['content-type'] ?? '');
        capturedParams = new URLSearchParams(String(init?.body));
        return new Response(JSON.stringify({ id: 'fb_reply_55' }), { status: 200 });
      }
      return new Response('Not found', { status: 404 });
    }) as typeof fetch;

    const res = await sendInboxReply({
      conversationId: 'conv-fb-1',
      userId: 'user-1',
      messageText: 'Appreciate it!',
      env: BASE_ENV,
      fetchImpl: fakeFetch,
    });

    expect(capturedType).toBe('application/x-www-form-urlencoded');
    expect(capturedParams.get('message')).toBe('Appreciate it!');
    expect(res.ok).toBe(true);
    expect(res.platformMessageId).toBe('fb_reply_55');
  });

  it('sends Instagram comment reply via /{id}/replies form-urlencoded', async () => {
    const sb = createSupabaseMock({
      accounts: [
        {
          id: 'ig-acc-1',
          user_id: 'user-1',
          platform: 'instagram',
          platform_account_id: 'ig_user_777',
          account_name: 'Leadway IG',
          capabilities: { comments_reply: true },
          connection_status: 'connected',
        },
      ],
      tokens: { 'ig-acc-1': { access: 'ig-user-tok' } },
      conversations: [
        {
          id: 'conv-ig-1',
          user_id: 'user-1',
          platform: 'instagram',
          social_account_id: 'ig-acc-1',
          platform_conversation_id: 'ig_comment_88',
          conversation_type: 'comment',
          can_reply: true,
          limitation_note: null,
          last_message_at: '2026-12-26T09:00:00.000Z',
          read_status: false,
          is_answered: false,
        },
      ],
    });

    let capturedType = '';
    let capturedParams = new URLSearchParams();
    const fakeFetch: typeof fetch = (async (url: string | URL | Request, init?: RequestInit) => {
      const u = String(url);
      const sbRes = await sb.handleSupabase(u, init);
      if (sbRes) return sbRes;

      if (u === 'https://graph.facebook.com/v25.0/ig_comment_88/replies') {
        capturedType = String((init?.headers as Record<string, string>)?.['content-type'] ?? '');
        capturedParams = new URLSearchParams(String(init?.body));
        return new Response(JSON.stringify({ id: 'ig_reply_88' }), { status: 200 });
      }
      return new Response('Not found', { status: 404 });
    }) as typeof fetch;

    const res = await sendInboxReply({
      conversationId: 'conv-ig-1',
      userId: 'user-1',
      messageText: 'Thank you!',
      env: BASE_ENV,
      fetchImpl: fakeFetch,
    });

    expect(capturedType).toBe('application/x-www-form-urlencoded');
    expect(capturedParams.get('message')).toBe('Thank you!');
    expect(res.ok).toBe(true);
    expect(res.platformMessageId).toBe('ig_reply_88');
  });

  it('refuses DM replies honestly under Meta Standard Access', async () => {
    const sb = createSupabaseMock({
      accounts: [
        {
          id: 'ig-acc-1',
          user_id: 'user-1',
          platform: 'instagram',
          platform_account_id: 'ig_user_777',
          account_name: 'Leadway IG',
          capabilities: { dms_public_followers: false },
          connection_status: 'connected',
        },
      ],
      conversations: [
        {
          id: 'conv-dm-1',
          user_id: 'user-1',
          platform: 'instagram',
          social_account_id: 'ig-acc-1',
          platform_conversation_id: 'dm:follower_42',
          conversation_type: 'dm',
          can_reply: false,
          limitation_note: 'Meta Standard Access does not allow replying to public follower DMs until App Review (Advanced Access) is approved.',
          last_message_at: '2026-12-26T09:00:00.000Z',
          read_status: false,
          is_answered: false,
        },
      ],
    });

    const fakeFetch: typeof fetch = (async (url: string | URL | Request, init?: RequestInit) => {
      const sbRes = await sb.handleSupabase(String(url), init);
      if (sbRes) return sbRes;
      throw new Error('Should not call platform API for refused DM reply');
    }) as typeof fetch;

    await expect(
      sendInboxReply({
        conversationId: 'conv-dm-1',
        userId: 'user-1',
        messageText: 'Hello!',
        env: BASE_ENV,
        fetchImpl: fakeFetch,
      }),
    ).rejects.toMatchObject({
      errorType: 'permanent',
      errorSource: 'validation',
      message: 'Direct message replies require Meta Advanced Access (App Review).',
    });
  });
});

describe('processMetaInboxWebhook', () => {
  it('normalizes an Instagram comment webhook change event and marks webhook_events processed', async () => {
    const sb = createSupabaseMock({
      accounts: [
        {
          id: 'ig-acc-1',
          user_id: 'user-1',
          platform: 'instagram',
          platform_account_id: 'ig_user_777',
          account_name: 'Leadway IG',
          username: 'leadway_ig',
          capabilities: { comments_reply: true },
          connection_status: 'connected',
        },
      ],
    });

    const res = await processMetaInboxWebhook({
      webhookEventId: 'wh-1',
      platform: 'instagram',
      eventType: 'comments',
      event: {
        kind: 'change',
        entryId: 'ig_user_777',
        field: 'comments',
        value: {
          id: 'ig_wh_c1',
          text: 'Awesome reel!',
          from: { id: 'fan_1', username: 'fan_handle' },
          media: { id: 'ig_media_99' },
        },
        time: 1766750400,
      },
      env: BASE_ENV,
      fetchImpl: (async (u: string | URL | Request, i?: RequestInit) =>
        (await sb.handleSupabase(String(u), i)) ?? new Response('', { status: 404 })) as typeof fetch,
    });

    expect(res).toEqual({ ok: true, status: 'processed' });
    expect(sb.conversations[0]).toMatchObject({
      platform: 'instagram',
      conversation_type: 'comment',
      platform_conversation_id: 'ig_wh_c1',
      associated_post_id: 'ig_media_99',
      can_reply: true,
      read_status: false,
      is_answered: false,
    });
    expect(sb.messages[0]).toMatchObject({
      platform_message_id: 'ig_wh_c1',
      message_text: 'Awesome reel!',
      direction: 'inbound',
    });
    expect(sb.webhookEvents['wh-1']).toMatchObject({ processing_status: 'processed' });
  });

  it('normalizes a DM messaging webhook event as read-only (can_reply=false) under Standard Access', async () => {
    const sb = createSupabaseMock({
      accounts: [
        {
          id: 'fb-acc-1',
          user_id: 'user-1',
          platform: 'facebook',
          platform_account_id: 'page_123',
          account_name: 'Leadway Page',
          capabilities: { dms_public_followers: false },
          connection_status: 'connected',
        },
      ],
    });

    const res = await processMetaInboxWebhook({
      webhookEventId: 'wh-dm-1',
      platform: 'facebook',
      eventType: 'messaging',
      event: {
        kind: 'messaging',
        entryId: 'page_123',
        messaging: {
          sender: { id: 'psid_555', name: 'Curious Follower' },
          recipient: { id: 'page_123' },
          timestamp: 1766750400000,
          message: { mid: 'm_dm_1', text: 'Do you ship internationally?' },
        },
      },
      env: BASE_ENV,
      fetchImpl: (async (u: string | URL | Request, i?: RequestInit) =>
        (await sb.handleSupabase(String(u), i)) ?? new Response('', { status: 404 })) as typeof fetch,
    });

    expect(res).toEqual({ ok: true, status: 'processed' });
    expect(sb.conversations[0]).toMatchObject({
      platform: 'facebook',
      conversation_type: 'dm',
      can_reply: false,
      limitation_note:
        'Meta Standard Access does not allow replying to public follower DMs until App Review (Advanced Access) is approved.',
      read_status: false,
      is_answered: false,
    });
    expect(sb.messages[0]).toMatchObject({
      platform_message_id: 'm_dm_1',
      message_text: 'Do you ship internationally?',
      direction: 'inbound',
    });
    expect(sb.webhookEvents['wh-dm-1']).toMatchObject({ processing_status: 'processed' });
  });

  it('marks unmatched account webhook events as ignored', async () => {
    const sb = createSupabaseMock({ accounts: [] });

    const res = await processMetaInboxWebhook({
      webhookEventId: 'wh-unmatched',
      platform: 'instagram',
      eventType: 'comments',
      event: {
        kind: 'change',
        entryId: 'unknown_ig_id',
        field: 'comments',
        value: { id: 'c_1', text: 'Hi' },
      },
      env: BASE_ENV,
      fetchImpl: (async (u: string | URL | Request, i?: RequestInit) =>
        (await sb.handleSupabase(String(u), i)) ?? new Response('', { status: 404 })) as typeof fetch,
    });

    expect(res).toEqual({ ok: true, status: 'ignored' });
    expect(sb.webhookEvents['wh-unmatched']).toMatchObject({ processing_status: 'ignored' });
    expect(sb.conversations).toHaveLength(0);
  });

  it('marks non-inbox webhook change fields (e.g. reactions) as ignored', async () => {
    const sb = createSupabaseMock({
      accounts: [
        {
          id: 'fb-acc-1',
          user_id: 'user-1',
          platform: 'facebook',
          platform_account_id: 'page_123',
          account_name: 'Leadway Page',
          capabilities: {},
          connection_status: 'connected',
        },
      ],
    });

    const res = await processMetaInboxWebhook({
      webhookEventId: 'wh-reaction',
      platform: 'facebook',
      eventType: 'change:feed',
      event: {
        kind: 'change',
        entryId: 'page_123',
        field: 'feed',
        value: { item: 'reaction', reaction_type: 'like', post_id: 'page_123_1' },
      },
      env: BASE_ENV,
      fetchImpl: (async (u: string | URL | Request, i?: RequestInit) =>
        (await sb.handleSupabase(String(u), i)) ?? new Response('', { status: 404 })) as typeof fetch,
    });

    expect(res).toEqual({ ok: true, status: 'ignored' });
    expect(sb.webhookEvents['wh-reaction']).toMatchObject({ processing_status: 'ignored' });
    expect(sb.conversations).toHaveLength(0);
  });
});

describe('leadway-media-proxy Inbox internal HTTP endpoints', () => {
  let server: Server;
  let baseUrl: string;

  beforeAll(async () => {
    server = createMediaProxyServer({
      secret: PROXY_SECRET,
      webhookSecret: WEBHOOK_SECRET,
      syncInbox: async ({ platform }) => ({
        ok: true,
        syncedAccounts: 1,
        upsertedConversations: 2,
        upsertedMessages: 3,
        warnings: [],
        platform,
      }),
      replyInbox: async ({ conversationId }) => ({
        ok: true,
        platformMessageId: 'reply_mock_1',
        conversationId,
      }),
      handleInboxWebhook: async ({ webhookEventId }) => ({
        ok: true,
        status: 'processed',
        webhookEventId,
      }),
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const addr = server.address();
    if (!addr || typeof addr === 'string') throw new Error('Unexpected address');
    baseUrl = `http://127.0.0.1:${addr.port}`;
  });

  afterAll(async () => {
    await new Promise<void>((resolve, reject) =>
      server.close((err) => (err ? reject(err) : resolve())),
    );
  });

  const cases = [
    {
      path: '/media/internal/inbox-sync',
      payload: { platform: 'youtube' },
      expected: { ok: true, syncedAccounts: 1, upsertedConversations: 2, upsertedMessages: 3 },
    },
    {
      path: '/media/internal/inbox-reply',
      payload: { conversationId: 'conv-1', userId: 'user-1', messageText: 'Hi!' },
      expected: { ok: true, platformMessageId: 'reply_mock_1' },
    },
    {
      path: '/media/internal/inbox-webhook',
      payload: { webhookEventId: 'wh-1', platform: 'instagram', eventType: 'comments', event: { kind: 'change' } },
      expected: { ok: true, status: 'processed' },
    },
  ];

  for (const tc of cases) {
    it(`protects POST ${tc.path} with HMAC and returns 200 when signed`, async () => {
      const body = JSON.stringify(tc.payload);

      const unauth = await fetch(`${baseUrl}${tc.path}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body,
      });
      expect(unauth.status).toBe(401);
      expect(await unauth.json()).toMatchObject({
        ok: false,
        errorType: 'permanent',
        errorSource: 'proxy',
      });

      const nowTs = Math.floor(Date.now() / 1000);
      const sig = signN8nWebhook(body, nowTs, WEBHOOK_SECRET);
      const okRes = await fetch(`${baseUrl}${tc.path}`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-leadway-timestamp': String(nowTs),
          'x-leadway-signature': sig,
        },
        body,
      });
      expect(okRes.status).toBe(200);
      expect(await okRes.json()).toMatchObject(tc.expected);
    });
  }
});
