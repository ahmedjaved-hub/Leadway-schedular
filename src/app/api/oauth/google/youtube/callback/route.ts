import { cookies } from 'next/headers';
import { NextResponse } from 'next/server';
import { requireOwnerSession } from '@/lib/auth/owner-guard';
import { getGoogleOAuthEnv, getServerEnv } from '@/lib/env';
import { exchangeGoogleAuthCode, verifyOAuthState } from '@/lib/google/oauth';
import {
  YOUTUBE_SCOPES,
  YOUTUBE_STATE_COOKIE,
  classifyYouTubeCallbackError,
  fetchMyYouTubeChannels,
  hasYouTubeUploadScope,
} from '@/lib/google/youtube';
import { encryptToken } from '@/lib/security/crypto';
import { redactSensitive } from '@/lib/security/redaction';
import { createAdminSupabaseClient } from '@/lib/supabase/admin';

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
      return NextResponse.redirect(
        `${env.NEXT_PUBLIC_APP_URL}/accounts?error=${encodeURIComponent(oauthError)}`,
      );
    }

    const code = url.searchParams.get('code');
    const state = url.searchParams.get('state');
    const cookieStore = await cookies();
    const cookieState = cookieStore.get(YOUTUBE_STATE_COOKIE)?.value ?? null;

    if (
      !code ||
      !state ||
      state !== cookieState ||
      !verifyOAuthState(state, session.user.id, env.TOKEN_ENCRYPTION_KEY)
    ) {
      return NextResponse.json({ error: 'Invalid or expired OAuth state' }, { status: 400 });
    }

    const { clientId, clientSecret } = getGoogleOAuthEnv();
    const redirectUri = `${env.NEXT_PUBLIC_APP_URL}/api/oauth/google/youtube/callback`;

    const tokens = await exchangeGoogleAuthCode(code, redirectUri, clientId, clientSecret);
    if (!hasYouTubeUploadScope(tokens.scope)) {
      const resp = NextResponse.redirect(
        `${env.NEXT_PUBLIC_APP_URL}/accounts?error=missing_youtube_scope`,
      );
      resp.cookies.delete({
        name: YOUTUBE_STATE_COOKIE,
        path: '/api/oauth/google/youtube/callback',
      });
      return resp;
    }

    const channels = await fetchMyYouTubeChannels(tokens.access_token);
    const admin = createAdminSupabaseClient();
    const expiryIso = new Date(Date.now() + tokens.expires_in * 1000).toISOString();
    const grantedScopes = (tokens.scope ?? YOUTUBE_SCOPES).split(/\s+/).filter(Boolean);

    const encAccess = encryptToken(tokens.access_token, env.TOKEN_ENCRYPTION_KEY);
    const encRefresh = tokens.refresh_token
      ? encryptToken(tokens.refresh_token, env.TOKEN_ENCRYPTION_KEY)
      : null;

    for (const ch of channels) {
      const { data: account, error: upsertErr } = await admin
        .from('social_accounts')
        .upsert(
          {
            user_id: session.user.id,
            platform: 'youtube',
            account_name: ch.title,
            platform_account_id: ch.channelId,
            username: ch.handle,
            token_expiry: expiryIso,
            permissions: grantedScopes,
            capabilities: {
              video_upload: true,
              comments: grantedScopes.includes('https://www.googleapis.com/auth/youtube.force-ssl'),
              analytics: grantedScopes.includes('https://www.googleapis.com/auth/yt-analytics.readonly'),
            },
            connection_status: 'connected',
            metadata: {
              thumbnailUrl: ch.thumbnailUrl,
              subscriberCount: ch.subscriberCount,
              videoCount: ch.videoCount,
              viewCount: ch.viewCount,
            },
          },
          { onConflict: 'user_id,platform,platform_account_id' },
        )
        .select('id')
        .single();

      if (upsertErr || !account) {
        console.error('[oauth/google/youtube/callback] upsert failed:', redactSensitive(upsertErr));
        return NextResponse.json({ error: 'Failed to save YouTube channel' }, { status: 500 });
      }

      const { error: tokErr } = await admin.rpc('upsert_social_account_token', {
        p_social_account_id: account.id,
        p_encrypted_access_token: encAccess,
        p_encrypted_refresh_token: encRefresh,
        p_key_version: 1,
      });
      if (tokErr) {
        console.error('[oauth/google/youtube/callback] token store failed:', redactSensitive(tokErr));
        return NextResponse.json({ error: 'Failed to store encrypted YouTube tokens' }, { status: 500 });
      }
    }

    const response = NextResponse.redirect(`${env.NEXT_PUBLIC_APP_URL}/accounts?connected=youtube`);
    response.cookies.delete({
      name: YOUTUBE_STATE_COOKIE,
      path: '/api/oauth/google/youtube/callback',
    });
    return response;
  } catch (err) {
    console.error('[oauth/google/youtube/callback] error:', redactSensitive(err));
    const code = classifyYouTubeCallbackError(err);
    const appUrl = process.env.NEXT_PUBLIC_APP_URL?.replace(/\/+$/, '');
    if (appUrl) {
      const resp = NextResponse.redirect(`${appUrl}/accounts?error=${encodeURIComponent(code)}`);
      resp.cookies.delete({
        name: YOUTUBE_STATE_COOKIE,
        path: '/api/oauth/google/youtube/callback',
      });
      return resp;
    }
    return NextResponse.json({ error: code }, { status: 500 });
  }
}
