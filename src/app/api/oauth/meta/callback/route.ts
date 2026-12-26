import { cookies } from 'next/headers';
import { NextResponse } from 'next/server';
import { requireOwnerSession } from '@/lib/auth/owner-guard';
import { getMetaOAuthEnv, getServerEnv } from '@/lib/env';
import { verifyOAuthState } from '@/lib/google/oauth';
import {
  META_OAUTH_STATE_COOKIE,
  classifyMetaCallbackError,
  discoverMetaPagesAndInstagram,
  exchangeMetaCodeForLongLivedToken,
  fetchMetaGrantedPermissions,
  hasRequiredMetaPublishingScopes,
  saveDiscoveredMetaAccounts,
} from '@/lib/meta/oauth';
import { redactSensitive } from '@/lib/security/redaction';

function clearStateCookie(response: NextResponse): NextResponse {
  response.cookies.delete({
    name: META_OAUTH_STATE_COOKIE,
    path: '/api/oauth/meta/callback',
  });
  return response;
}

export async function GET(request: Request) {
  try {
    const session = await requireOwnerSession();
    if (!session.ok) {
      return NextResponse.json({ error: session.error }, { status: session.status });
    }

    const env = getServerEnv();
    const url = new URL(request.url);
    const oauthError = url.searchParams.get('error');
    if (oauthError) {
      return clearStateCookie(
        NextResponse.redirect(
          `${env.NEXT_PUBLIC_APP_URL}/accounts?error=${encodeURIComponent(oauthError)}`,
        ),
      );
    }

    const code = url.searchParams.get('code');
    const state = url.searchParams.get('state');
    const cookieStore = await cookies();
    const cookieState = cookieStore.get(META_OAUTH_STATE_COOKIE)?.value ?? null;

    if (
      !code ||
      !state ||
      state !== cookieState ||
      !verifyOAuthState(state, session.user.id, env.TOKEN_ENCRYPTION_KEY)
    ) {
      return clearStateCookie(
        NextResponse.json({ error: 'Invalid or expired OAuth state' }, { status: 400 }),
      );
    }

    const { appId, appSecret, graphVersion } = getMetaOAuthEnv();
    const redirectUri = `${env.NEXT_PUBLIC_APP_URL}/api/oauth/meta/callback`;

    const tokenResult = await exchangeMetaCodeForLongLivedToken({
      code,
      redirectUri,
      appId,
      appSecret,
      graphVersion,
    });

    const grantedScopes = await fetchMetaGrantedPermissions({
      accessToken: tokenResult.accessToken,
      graphVersion,
    });
    const scopeCheck = hasRequiredMetaPublishingScopes(grantedScopes);
    if (!scopeCheck.canPublishFacebook) {
      return clearStateCookie(
        NextResponse.redirect(`${env.NEXT_PUBLIC_APP_URL}/accounts?error=missing_permissions`),
      );
    }

    const { pages, instagramAccounts } = await discoverMetaPagesAndInstagram({
      userAccessToken: tokenResult.accessToken,
      graphVersion,
    });
    if (pages.length === 0) {
      return clearStateCookie(
        NextResponse.redirect(`${env.NEXT_PUBLIC_APP_URL}/accounts?error=no_pages_found`),
      );
    }

    const saved = await saveDiscoveredMetaAccounts({
      userId: session.user.id,
      userAccessToken: tokenResult.accessToken,
      userTokenExpiryIso: tokenResult.tokenExpiryIso,
      grantedScopes,
      pages,
      instagramAccounts,
    });

    const warningQuery =
      !scopeCheck.canPublishInstagram && (saved.skippedInstagramDueToScope > 0 || instagramAccounts.length === 0)
        ? '&warning=missing_instagram_scope'
        : '';

    return clearStateCookie(
      NextResponse.redirect(`${env.NEXT_PUBLIC_APP_URL}/accounts?connected=meta${warningQuery}`),
    );
  } catch (err) {
    console.error('[oauth/meta/callback] error:', redactSensitive(err));
    const code = classifyMetaCallbackError(err);
    const appUrl = process.env.NEXT_PUBLIC_APP_URL?.replace(/\/+$/, '');
    if (appUrl) {
      return clearStateCookie(
        NextResponse.redirect(`${appUrl}/accounts?error=${encodeURIComponent(code)}`),
      );
    }
    return clearStateCookie(NextResponse.json({ error: code }, { status: 500 }));
  }
}
