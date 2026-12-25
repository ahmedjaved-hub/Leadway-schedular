import { describe, expect, it } from 'vitest';
import { parsePublicEnv, parseServerEnv } from '@/lib/env';

const VALID_HEX_32 = 'a'.repeat(64);
const BASE_ENV = {
  NEXT_PUBLIC_SUPABASE_URL: 'https://example.supabase.co',
  NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_test_key',
  NEXT_PUBLIC_APP_URL: 'https://leadway.vercel.app',
  SUPABASE_SERVICE_ROLE_KEY: 'sb_secret_service_role',
  OWNER_EMAIL: 'owner@example.com',
  TOKEN_ENCRYPTION_KEY: VALID_HEX_32,
  N8N_WEBHOOK_BASE_URL: 'https://leadway.duckdns.org',
  N8N_WEBHOOK_SECRET: 'super-secret-webhook-key-32-chars!!',
  MEDIA_PROXY_BASE_URL: 'https://leadway.duckdns.org/media',
  MEDIA_PROXY_SECRET: 'super-secret-media-key-32-chars!!!!',
};

describe('env validation', () => {
  it('parses valid public env without including server secrets', () => {
    const pub = parsePublicEnv(BASE_ENV);
    expect(pub.NEXT_PUBLIC_SUPABASE_URL).toBe('https://example.supabase.co');
    expect('SUPABASE_SERVICE_ROLE_KEY' in pub).toBe(false);
    expect('TOKEN_ENCRYPTION_KEY' in pub).toBe(false);
  });

  it('rejects TOKEN_ENCRYPTION_KEY that is not 64 hex characters (32 bytes)', () => {
    expect(() =>
      parseServerEnv({ ...BASE_ENV, TOKEN_ENCRYPTION_KEY: 'a'.repeat(62) }),
    ).toThrow(/TOKEN_ENCRYPTION_KEY/);
    expect(() =>
      parseServerEnv({ ...BASE_ENV, TOKEN_ENCRYPTION_KEY: 'z'.repeat(64) }),
    ).toThrow(/TOKEN_ENCRYPTION_KEY/);
  });

  it('rejects missing or invalid OWNER_EMAIL', () => {
    expect(() =>
      parseServerEnv({ ...BASE_ENV, OWNER_EMAIL: 'not-an-email' }),
    ).toThrow(/OWNER_EMAIL/);
  });

  it('normalizes OWNER_EMAIL to lowercase', () => {
    const parsed = parseServerEnv({ ...BASE_ENV, OWNER_EMAIL: 'Owner@Example.COM' });
    expect(parsed.OWNER_EMAIL).toBe('owner@example.com');
  });
});
