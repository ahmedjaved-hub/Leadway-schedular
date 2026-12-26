import { NextResponse } from 'next/server';
import { requireOwnerSession } from '@/lib/auth/owner-guard';
import { getGoogleOAuthEnv, getServerEnv } from '@/lib/env';
import { createOAuthState } from '@/lib/google/oauth';
import { YOUTUBE_STATE_COOKIE, buildYouTubeAuthUrl } from '@/lib/google/youtube';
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
    const redirectUri = `${env.NEXT_PUBLIC_APP_URL}/api/oauth/google/youtube/callback`;

    const authUrl = buildYouTubeAuthUrl({ clientId, redirectUri, state });
    const response = NextResponse.redirect(authUrl);
    response.cookies.set(YOUTUBE_STATE_COOKIE, state, {
      httpOnly: true,
      sameSite: 'lax',
      secure: env.NEXT_PUBLIC_APP_URL.startsWith('https://'),
      path: '/api/oauth/google/youtube/callback',
      maxAge: 600,
    });
    return response;
  } catch (err) {
    console.error('[oauth/google/youtube/start] error:', redactSensitive(err));
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Unable to start YouTube OAuth' },
      { status: 500 },
    );
  }
}
