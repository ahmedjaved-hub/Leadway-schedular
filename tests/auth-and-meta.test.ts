import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { isAuthorizedOwnerEmail, evaluateOwnerUser } from '@/lib/auth/owner-guard';
import { handleMetaDataDeletion } from '@/lib/meta/data-deletion';

describe('single-owner guard', () => {
  it('returns 401 when no user is authenticated', () => {
    expect(evaluateOwnerUser(null, 'owner@example.com')).toEqual({
      ok: false,
      status: 401,
      error: 'Authentication required',
    });
  });

  it('returns 403 when an authenticated Supabase user does not match OWNER_EMAIL', () => {
    expect(
      evaluateOwnerUser({ id: 'u2', email: 'stranger@example.com' }, 'owner@example.com'),
    ).toEqual({
      ok: false,
      status: 403,
      error: 'Forbidden: account is not the Leadway owner',
    });
  });

  it('authorizes matching OWNER_EMAIL case-insensitively', () => {
    expect(isAuthorizedOwnerEmail('Owner@Example.com', 'owner@example.com')).toBe(true);
    expect(
      evaluateOwnerUser({ id: 'u1', email: 'Owner@Example.com' }, 'owner@example.com'),
    ).toEqual({
      ok: true,
      user: { id: 'u1', email: 'Owner@Example.com' },
    });
  });
});

describe('Meta Live Mode data deletion callback', () => {
  it('returns confirmation_code and status URL for a valid signed_request', () => {
    const secret = 'meta-app-secret';
    const payload = Buffer.from(JSON.stringify({ user_id: '98765', algorithm: 'HMAC-SHA256' })).toString('base64url');
    const sig = createHmac('sha256', secret).update(payload).digest('base64url');
    const res = handleMetaDataDeletion(`${sig}.${payload}`, secret, 'https://leadway.vercel.app');

    expect(res.status).toBe(200);
    expect(typeof res.body.confirmation_code).toBe('string');
    expect(String(res.body.url)).toMatch(/^https:\/\/leadway\.vercel\.app\/privacy\?deletion=/);
  });

  it('returns 400 when signed_request is missing or tampered', () => {
    expect(handleMetaDataDeletion(null, 'meta-app-secret', 'https://leadway.vercel.app').status).toBe(400);
    expect(handleMetaDataDeletion('bad.payload', 'meta-app-secret', 'https://leadway.vercel.app').status).toBe(400);
  });
});
