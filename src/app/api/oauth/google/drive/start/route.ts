import { NextResponse } from 'next/server';
import { requireOwnerSession } from '@/lib/auth/owner-guard';
import { getGoogleOAuthEnv, getServerEnv } from '@/lib/env';
import {
  OAUTH_STATE_COOKIE,
  buildGoogleDriveAuthUrl,
  createOAuthState,
} from '@/lib/google/oauth';
import { redactSensitive } from '@/lib/security/redaction';

export async function GET() {
  try {
    const session = await requireOwnerSession();
    if (!session.ok) {
      return NextResponse.json({ error: session.error }, { status: session.status });
    }

    const env = getServerEnv();
    const { clientId } = getGoogleOAuthEnv();
    const state = createOAuthState(session.user.id, env.TOKEN_ENCRYPTION_KEY);
    const redirectUri = `${env.NEXT_PUBLIC_APP_URL}/api/oauth/google/drive/callback`;

    const authUrl = buildGoogleDriveAuthUrl({ clientId, redirectUri, state });
    const response = NextResponse.redirect(authUrl);
    response.cookies.set(OAUTH_STATE_COOKIE, state, {
      httpOnly: true,
      sameSite: 'lax',
      secure: env.NEXT_PUBLIC_APP_URL.startsWith('https://'),
      path: '/api/oauth/google/drive/callback',
      maxAge: 600,
    });
    return response;
  } catch (err) {
    console.error('[oauth/google/drive/start] error:', redactSensitive(err));
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Unable to start Google Drive OAuth' },
      { status: 500 },
    );
  }
}
