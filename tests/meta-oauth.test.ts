import { afterEach, describe, expect, it, vi } from 'vitest';
import { getMetaOAuthEnv, parseServerEnv } from '@/lib/env';

const { mockFrom, mockRpc } = vi.hoisted(() => ({
  mockFrom: vi.fn(),
  mockRpc: vi.fn(),
}));

vi.mock('@/lib/supabase/admin', () => ({
  createAdminSupabaseClient: () => ({
    from: mockFrom,
    rpc: mockRpc,
  }),
}));

import {
  META_OAUTH_SCOPES,
  buildMetaAuthorizeUrl,
  classifyMetaCallbackError,
  discoverMetaPagesAndInstagram,
  exchangeMetaCodeForLongLivedToken,
  fetchMetaGrantedPermissions,
  hasRequiredMetaPublishingScopes,
  saveDiscoveredMetaAccounts,
} from '@/lib/meta/oauth';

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
};

describe('Meta env configuration', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('defaults Meta env fields and falls back empty META_GRAPH_API_VERSION to v25.0', () => {
    const parsedDefault = parseServerEnv(BASE_ENV);
    expect(parsedDefault.META_APP_ID).toBe('');
    expect(parsedDefault.META_LOGIN_CONFIG_ID).toBe('');
    expect(parsedDefault.META_WEBHOOK_VERIFY_TOKEN).toBe('');
    expect(parsedDefault.META_GRAPH_API_VERSION).toBe('v25.0');

    const parsedEmpty = parseServerEnv({
      ...BASE_ENV,
      META_GRAPH_API_VERSION: '',
    });
    expect(parsedEmpty.META_GRAPH_API_VERSION).toBe('v25.0');

    const parsedCustom = parseServerEnv({
      ...BASE_ENV,
      META_APP_ID: '123456789',
      META_LOGIN_CONFIG_ID: 'cfg_999',
      META_GRAPH_API_VERSION: 'v24.0',
    });
    expect(parsedCustom.META_APP_ID).toBe('123456789');
    expect(parsedCustom.META_LOGIN_CONFIG_ID).toBe('cfg_999');
    expect(parsedCustom.META_GRAPH_API_VERSION).toBe('v24.0');
  });

  it('rejects malformed META_GRAPH_API_VERSION', () => {
    expect(() =>
      parseServerEnv({
        ...BASE_ENV,
        META_GRAPH_API_VERSION: '25.0',
      }),
    ).toThrow(/META_GRAPH_API_VERSION/);
  });

  it('getMetaOAuthEnv throws when META_APP_ID or META_APP_SECRET is missing', () => {
    for (const [k, v] of Object.entries(BASE_ENV)) {
      vi.stubEnv(k, v);
    }
    vi.stubEnv('META_APP_ID', '');
    vi.stubEnv('META_APP_SECRET', '');
    expect(() => getMetaOAuthEnv()).toThrow(/META_APP_ID/);

    vi.stubEnv('META_APP_ID', '987654321');
    vi.stubEnv('META_APP_SECRET', 'super-meta-secret');
    vi.stubEnv('META_LOGIN_CONFIG_ID', 'biz_cfg');
    vi.stubEnv('META_GRAPH_API_VERSION', '');
    expect(getMetaOAuthEnv()).toEqual({
      appId: '987654321',
      appSecret: 'super-meta-secret',
      loginConfigId: 'biz_cfg',
      graphVersion: 'v25.0',
    });
  });
});

describe('Meta OAuth URL & scope helpers', () => {
  it('builds standard Meta authorize URL with publishing scopes', () => {
    const url = new URL(
      buildMetaAuthorizeUrl({
        appId: '12345',
        redirectUri: 'https://leadway.vercel.app/api/oauth/meta/callback',
        state: 'signed-state',
        graphVersion: 'v25.0',
      }),
    );

    expect(url.origin + url.pathname).toBe('https://www.facebook.com/v25.0/dialog/oauth');
    expect(url.searchParams.get('client_id')).toBe('12345');
    expect(url.searchParams.get('redirect_uri')).toBe(
      'https://leadway.vercel.app/api/oauth/meta/callback',
    );
    expect(url.searchParams.get('state')).toBe('signed-state');
    expect(url.searchParams.get('response_type')).toBe('code');
    expect(url.searchParams.get('scope')).toBe(META_OAUTH_SCOPES.join(','));
    expect(META_OAUTH_SCOPES).toEqual([
      'pages_show_list',
      'pages_read_engagement',
      'pages_manage_posts',
      'pages_read_user_content',
      'pages_manage_engagement',
      'read_insights',
      'instagram_basic',
      'instagram_content_publish',
      'instagram_manage_comments',
      'instagram_manage_insights',
    ]);
    expect(url.searchParams.get('config_id')).toBeNull();
    expect(url.searchParams.get('override_default_response_type')).toBeNull();
  });

  it('builds Facebook Login for Business authorize URL when loginConfigId is set', () => {
    const url = new URL(
      buildMetaAuthorizeUrl({
        appId: '12345',
        redirectUri: 'https://leadway.vercel.app/api/oauth/meta/callback',
        state: 'signed-state',
        graphVersion: 'v25.0',
        loginConfigId: 'cfg_123',
      }),
    );

    expect(url.origin + url.pathname).toBe('https://www.facebook.com/v25.0/dialog/oauth');
    expect(url.searchParams.get('config_id')).toBe('cfg_123');
    expect(url.searchParams.get('override_default_response_type')).toBe('true');
    expect(url.searchParams.get('scope')).toBeNull();
  });

  it('enforces required Facebook & Instagram publishing scopes fail-closed', () => {
    expect(hasRequiredMetaPublishingScopes([])).toMatchObject({
      canPublishFacebook: false,
      canPublishInstagram: false,
    });

    expect(
      hasRequiredMetaPublishingScopes(['pages_show_list', 'pages_read_engagement']),
    ).toMatchObject({
      canPublishFacebook: false,
      canPublishInstagram: false,
    });

    expect(
      hasRequiredMetaPublishingScopes([
        'pages_show_list',
        'pages_read_engagement',
        'pages_manage_posts',
      ]),
    ).toMatchObject({
      canPublishFacebook: true,
      canPublishInstagram: false,
    });

    expect(
      hasRequiredMetaPublishingScopes([
        'pages_show_list',
        'pages_read_engagement',
        'pages_manage_posts',
        'instagram_basic',
        'instagram_content_publish',
      ]),
    ).toMatchObject({
      canPublishFacebook: true,
      canPublishInstagram: true,
    });

    expect(hasRequiredMetaPublishingScopes([...META_OAUTH_SCOPES])).toMatchObject({
      canPublishFacebook: true,
      canPublishInstagram: true,
    });
  });
});

describe('Meta token exchange, permissions & discovery', () => {
  it('exchanges code for short-lived token then 60-day long-lived token via POST form body (never query strings)', async () => {
    const calls: Array<{ url: string; method: string; body: string }> = [];
    const mockFetch = async (input: RequestInfo | URL, init?: RequestInit) => {
      calls.push({
        url: String(input),
        method: init?.method ?? 'GET',
        body: String(init?.body ?? ''),
      });
      if (calls.length === 1) {
        return new Response(
          JSON.stringify({ access_token: 'short_tok_123', token_type: 'bearer' }),
          { status: 200 },
        );
      }
      return new Response(
        JSON.stringify({ access_token: 'long_tok_456', expires_in: 5183900 }),
        { status: 200 },
      );
    };

    const result = await exchangeMetaCodeForLongLivedToken({
      code: 'auth_code_1',
      redirectUri: 'https://leadway.vercel.app/api/oauth/meta/callback',
      appId: 'app_1',
      appSecret: 'secret_1',
      graphVersion: 'v25.0',
      fetchImpl: mockFetch as typeof fetch,
    });

    expect(calls).toHaveLength(2);
    expect(calls[0].url).toBe('https://graph.facebook.com/v25.0/oauth/access_token');
    expect(calls[0].method).toBe('POST');
    const firstForm = new URLSearchParams(calls[0].body);
    expect(firstForm.get('code')).toBe('auth_code_1');
    expect(firstForm.get('client_id')).toBe('app_1');
    expect(firstForm.get('client_secret')).toBe('secret_1');

    expect(calls[1].url).toBe('https://graph.facebook.com/v25.0/oauth/access_token');
    expect(calls[1].method).toBe('POST');
    const secondForm = new URLSearchParams(calls[1].body);
    expect(secondForm.get('grant_type')).toBe('fb_exchange_token');
    expect(secondForm.get('fb_exchange_token')).toBe('short_tok_123');
    expect(secondForm.get('client_secret')).toBe('secret_1');

    expect(result.accessToken).toBe('long_tok_456');
    expect(result.expiresIn).toBe(5183900);
    expect(Date.parse(result.tokenExpiryIso)).toBeGreaterThan(Date.now() + 50 * 86400 * 1000);
  });

  it('defaults long-lived token expiresIn to 5184000 when omitted', async () => {
    let step = 0;
    const mockFetch = async () => {
      step += 1;
      return new Response(
        JSON.stringify({ access_token: step === 1 ? 'short_tok' : 'long_tok_default' }),
        { status: 200 },
      );
    };

    const result = await exchangeMetaCodeForLongLivedToken({
      code: 'auth_code_2',
      redirectUri: 'https://leadway.vercel.app/api/oauth/meta/callback',
      appId: 'app_1',
      appSecret: 'secret_1',
      graphVersion: 'v25.0',
      fetchImpl: mockFetch as typeof fetch,
    });

    expect(result.expiresIn).toBe(5184000);
    expect(result.accessToken).toBe('long_tok_default');
  });

  it('throws safe token exchange error without leaking secrets on Graph API failure', async () => {
    const failingFetch = async () =>
      new Response(
        JSON.stringify({
          error: { message: 'Invalid verification code format', code: 100 },
        }),
        { status: 400 },
      );

    await expect(
      exchangeMetaCodeForLongLivedToken({
        code: 'bad_code',
        redirectUri: 'https://leadway.vercel.app/api/oauth/meta/callback',
        appId: 'app_1',
        appSecret: 'super_secret_do_not_leak',
        graphVersion: 'v25.0',
        fetchImpl: failingFetch as typeof fetch,
      }),
    ).rejects.toThrow(/Meta token exchange failed \(400 - code 100/);
  });

  it('fetches only granted permissions from /me/permissions', async () => {
    const mockFetch = async (_input: RequestInfo | URL, init?: RequestInit) => {
      expect((init?.headers as Record<string, string>)?.Authorization).toBe('Bearer user_tok');
      return new Response(
        JSON.stringify({
          data: [
            { permission: 'pages_show_list', status: 'granted' },
            { permission: 'pages_manage_posts', status: 'granted' },
            { permission: 'instagram_content_publish', status: 'declined' },
          ],
        }),
        { status: 200 },
      );
    };

    const granted = await fetchMetaGrantedPermissions({
      accessToken: 'user_tok',
      graphVersion: 'v25.0',
      fetchImpl: mockFetch as typeof fetch,
    });

    expect(granted).toEqual(['pages_show_list', 'pages_manage_posts']);
  });

  it('discovers paginated Facebook Pages and linked Instagram accounts', async () => {
    let callCount = 0;
    const mockFetch = async (input: RequestInfo | URL, init?: RequestInit) => {
      callCount += 1;
      const url = String(input);
      expect((init?.headers as Record<string, string>)?.Authorization).toBe('Bearer user_tok');

      if (callCount === 1) {
        expect(url).toContain('https://graph.facebook.com/v25.0/me/accounts');
        return new Response(
          JSON.stringify({
            data: [
              {
                id: 'page_1',
                name: 'Leadway Studio',
                username: 'leadwaystudio',
                access_token: 'page_tok_1',
                tasks: ['MANAGE', 'CREATE_CONTENT'],
                instagram_business_account: {
                  id: 'ig_1',
                  username: 'leadway.ig',
                  name: 'Leadway IG',
                },
              },
            ],
            paging: {
              next: 'https://graph.facebook.com/v25.0/me/accounts?after=cursor_2',
            },
          }),
          { status: 200 },
        );
      }

      expect(url).toBe('https://graph.facebook.com/v25.0/me/accounts?after=cursor_2');
      return new Response(
        JSON.stringify({
          data: [
            {
              id: 'page_2',
              name: 'Leadway Labs',
              access_token: 'page_tok_2',
              tasks: ['CREATE_CONTENT'],
            },
          ],
        }),
        { status: 200 },
      );
    };

    const discovered = await discoverMetaPagesAndInstagram({
      userAccessToken: 'user_tok',
      graphVersion: 'v25.0',
      fetchImpl: mockFetch as typeof fetch,
    });

    expect(callCount).toBe(2);
    expect(discovered.pages).toEqual([
      {
        pageId: 'page_1',
        name: 'Leadway Studio',
        username: 'leadwaystudio',
        pageAccessToken: 'page_tok_1',
        tasks: ['MANAGE', 'CREATE_CONTENT'],
        linkedInstagramId: 'ig_1',
      },
      {
        pageId: 'page_2',
        name: 'Leadway Labs',
        username: null,
        pageAccessToken: 'page_tok_2',
        tasks: ['CREATE_CONTENT'],
        linkedInstagramId: null,
      },
    ]);
    expect(discovered.instagramAccounts).toEqual([
      {
        igUserId: 'ig_1',
        username: 'leadway.ig',
        name: 'Leadway IG',
        linkedPageId: 'page_1',
        linkedPageName: 'Leadway Studio',
        linkedPageTasks: ['MANAGE', 'CREATE_CONTENT'],
      },
    ]);
  });

  it('classifies Meta callback errors into safe error codes without leaking tokens', () => {
    expect(
      classifyMetaCallbackError(new Error('META_APP_ID and META_APP_SECRET must be configured')),
    ).toBe('missing_meta_env');
    expect(classifyMetaCallbackError(new Error('Missing required Meta publishing permissions'))).toBe(
      'missing_permissions',
    );
    expect(classifyMetaCallbackError(new Error('No Facebook Pages found for this account'))).toBe(
      'no_pages_found',
    );
    expect(
      classifyMetaCallbackError(
        new Error('Meta token exchange failed with access_token=EAABsecret123'),
      ),
    ).toBe('token_exchange_failed');
    expect(classifyMetaCallbackError(new Error('Unexpected EAA_SECRET_TOKEN failure'))).toBe(
      'oauth_failed',
    );
  });
});

describe('saveDiscoveredMetaAccounts', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.clearAllMocks();
  });

  it('requires both pages_read_user_content and pages_read_engagement for Facebook Page comments_read capability', async () => {
    for (const [k, v] of Object.entries(BASE_ENV)) {
      vi.stubEnv(k, v);
    }

    const upsertedPayloads: Array<Record<string, unknown>> = [];
    mockFrom.mockReturnValue({
      upsert: (payload: Record<string, unknown>) => {
        upsertedPayloads.push(payload);
        return {
          select: () => ({
            single: async () => ({ data: { id: 'acct-uuid-1' }, error: null }),
          }),
        };
      },
    });
    mockRpc.mockResolvedValue({ error: null });

    const page = {
      pageId: 'page_1',
      name: 'Leadway Studio',
      username: 'leadwaystudio',
      pageAccessToken: 'page_tok_1',
      tasks: ['MANAGE', 'CREATE_CONTENT'],
      linkedInstagramId: null,
    };

    await saveDiscoveredMetaAccounts({
      userId: 'user-1',
      userAccessToken: 'user-tok-1',
      userTokenExpiryIso: new Date(Date.now() + 86400_000).toISOString(),
      grantedScopes: ['pages_show_list', 'pages_read_engagement', 'pages_manage_posts'],
      pages: [page],
      instagramAccounts: [],
    });

    await saveDiscoveredMetaAccounts({
      userId: 'user-1',
      userAccessToken: 'user-tok-1',
      userTokenExpiryIso: new Date(Date.now() + 86400_000).toISOString(),
      grantedScopes: [
        'pages_show_list',
        'pages_read_engagement',
        'pages_read_user_content',
        'pages_manage_posts',
      ],
      pages: [page],
      instagramAccounts: [],
    });

    expect(upsertedPayloads).toHaveLength(2);
    expect((upsertedPayloads[0].capabilities as Record<string, unknown>).comments_read).toBe(false);
    expect((upsertedPayloads[1].capabilities as Record<string, unknown>).comments_read).toBe(true);
    expect((upsertedPayloads[0].capabilities as Record<string, unknown>).insights_read).toBe(false);
  });

  it('sets insights_read capability on Facebook and Instagram accounts based on optional insights scopes', async () => {
    for (const [k, v] of Object.entries(BASE_ENV)) {
      vi.stubEnv(k, v);
    }

    const upsertedPayloads: Array<Record<string, unknown>> = [];
    mockFrom.mockReturnValue({
      upsert: (payload: Record<string, unknown>) => {
        upsertedPayloads.push(payload);
        return {
          select: () => ({
            single: async () => ({ data: { id: `acct-uuid-${upsertedPayloads.length}` }, error: null }),
          }),
        };
      },
    });
    mockRpc.mockResolvedValue({ error: null });

    const page = {
      pageId: 'page_1',
      name: 'Leadway Studio',
      username: 'leadwaystudio',
      pageAccessToken: 'page_tok_1',
      tasks: ['MANAGE', 'CREATE_CONTENT'],
      linkedInstagramId: 'ig_1',
    };
    const ig = {
      igUserId: 'ig_1',
      username: 'leadway.ig',
      name: 'Leadway IG',
      linkedPageId: 'page_1',
      linkedPageName: 'Leadway Studio',
      linkedPageTasks: ['MANAGE', 'CREATE_CONTENT'],
    };

    await saveDiscoveredMetaAccounts({
      userId: 'user-1',
      userAccessToken: 'user-tok-1',
      userTokenExpiryIso: new Date(Date.now() + 86400_000).toISOString(),
      grantedScopes: [
        'pages_show_list',
        'pages_read_engagement',
        'pages_manage_posts',
        'read_insights',
        'instagram_basic',
        'instagram_content_publish',
      ],
      pages: [page],
      instagramAccounts: [ig],
    });

    await saveDiscoveredMetaAccounts({
      userId: 'user-1',
      userAccessToken: 'user-tok-1',
      userTokenExpiryIso: new Date(Date.now() + 86400_000).toISOString(),
      grantedScopes: [
        'pages_show_list',
        'pages_read_engagement',
        'pages_manage_posts',
        'instagram_basic',
        'instagram_content_publish',
        'instagram_manage_insights',
      ],
      pages: [page],
      instagramAccounts: [ig],
    });

    expect(upsertedPayloads).toHaveLength(4);
    expect((upsertedPayloads[0].capabilities as Record<string, unknown>).insights_read).toBe(true);
    expect((upsertedPayloads[1].capabilities as Record<string, unknown>).insights_read).toBe(false);
    expect((upsertedPayloads[2].capabilities as Record<string, unknown>).insights_read).toBe(false);
    expect((upsertedPayloads[3].capabilities as Record<string, unknown>).insights_read).toBe(true);
  });
});
