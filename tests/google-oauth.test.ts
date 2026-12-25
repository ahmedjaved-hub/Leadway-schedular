import { describe, expect, it } from 'vitest';
import {
  GOOGLE_DRIVE_SCOPES,
  buildGoogleDriveAuthUrl,
  createOAuthState,
  refreshGoogleAccessToken,
  verifyOAuthState,
} from '@/lib/google/oauth';

describe('Google Drive OAuth helpers', () => {
  it('signs and verifies CSRF state and rejects tampered, wrong-user, or expired (>600s) state', () => {
    const secret = 'state-signing-secret-32-chars!!!!';
    const now = 1_766_700_000;
    const state = createOAuthState('user-1', secret, now);

    expect(verifyOAuthState(state, 'user-1', secret, now + 120)).toBe(true);
    expect(verifyOAuthState(state, 'user-2', secret, now + 120)).toBe(false);
    expect(verifyOAuthState(`${state}x`, 'user-1', secret, now + 120)).toBe(false);
    expect(verifyOAuthState(state, 'user-1', secret, now + 601)).toBe(false);
  });

  it('builds Google OAuth authorize URL with drive.file, offline access, and consent prompt', () => {
    const url = new URL(
      buildGoogleDriveAuthUrl({
        clientId: 'cid.apps.googleusercontent.com',
        redirectUri: 'https://leadway.vercel.app/api/oauth/google/drive/callback',
        state: 'signed-state',
      }),
    );
    expect(url.origin + url.pathname).toBe('https://accounts.google.com/o/oauth2/v2/auth');
    expect(url.searchParams.get('scope')).toBe(GOOGLE_DRIVE_SCOPES);
    expect(url.searchParams.get('access_type')).toBe('offline');
    expect(url.searchParams.get('prompt')).toBe('consent');
    expect(url.searchParams.get('state')).toBe('signed-state');
  });

  it('classifies Google invalid_grant responses as revoked during token refresh', async () => {
    const fakeFetch = async () =>
      new Response(JSON.stringify({ error: 'invalid_grant', error_description: 'Token revoked' }), {
        status: 400,
      });
    const res = await refreshGoogleAccessToken('rt', 'cid', 'csec', fakeFetch as typeof fetch);
    expect(res).toEqual({ ok: false, revoked: true, error: 'Token revoked' });
  });
});
