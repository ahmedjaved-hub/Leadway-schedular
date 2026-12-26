import { NextResponse } from 'next/server';
import { requireOwnerSession } from '@/lib/auth/owner-guard';
import { getMetaOAuthEnv, getServerEnv } from '@/lib/env';
import { createOAuthState } from '@/lib/google/oauth';
import {
  META_OAUTH_STATE_COOKIE,
  buildMetaAuthorizeUrl,
  classifyMetaCallbackError,
} from '@/lib/meta/oauth';
import { redactSensitive } from '@/lib/security/redaction';

export async function GET() {
  try {
    const session = await requireOwnerSession();
    if (!session.ok) {
      return NextResponse.json({ error: session.error }, { status: session.status });
    }

    const env = getServerEnv();
    const { appId, loginConfigId, graphVersion } = getMetaOAuthEnv();
    const state = createOAuthState(session.user.id, env.TOKEN_ENCRYPTION_KEY);
    const redirectUri = `${env.NEXT_PUBLIC_APP_URL}/api/oauth/meta/callback`;

    const authUrl = buildMetaAuthorizeUrl({
      appId,
      redirectUri,
      state,
      graphVersion,
      loginConfigId,
    });

    const response = NextResponse.redirect(authUrl);
    response.cookies.set(META_OAUTH_STATE_COOKIE, state, {
      httpOnly: true,
      sameSite: 'lax',
      secure: env.NEXT_PUBLIC_APP_URL.startsWith('https://'),
      path: '/api/oauth/meta/callback',
      maxAge: 600,
    });
    return response;
  } catch (err) {
    console.error('[oauth/meta/start] error:', redactSensitive(err));
    const code = classifyMetaCallbackError(err);
    const appUrl = process.env.NEXT_PUBLIC_APP_URL?.replace(/\/+$/, '');
    if (appUrl) {
      return NextResponse.redirect(`${appUrl}/accounts?error=${encodeURIComponent(code)}`);
    }
    return NextResponse.json({ error: code }, { status: 500 });
  }
}
