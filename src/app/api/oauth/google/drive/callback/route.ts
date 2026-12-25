import { cookies } from 'next/headers';
import { NextResponse } from 'next/server';
import { requireOwnerSession } from '@/lib/auth/owner-guard';
import { getGoogleOAuthEnv, getServerEnv } from '@/lib/env';
import {
  GOOGLE_DRIVE_SCOPES,
  OAUTH_STATE_COOKIE,
  exchangeGoogleAuthCode,
  fetchGoogleUserInfo,
  hasDriveFileScope,
  verifyOAuthState,
} from '@/lib/google/oauth';
import { encryptToken } from '@/lib/security/crypto';
import { redactSensitive } from '@/lib/security/redaction';
import { resolveOrCreateRootFolder } from '@/lib/google/drive';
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
    const cookieState = cookieStore.get(OAUTH_STATE_COOKIE)?.value ?? null;

    if (
      !code ||
      !state ||
      state !== cookieState ||
      !verifyOAuthState(state, session.user.id, env.TOKEN_ENCRYPTION_KEY)
    ) {
      return NextResponse.json({ error: 'Invalid or expired OAuth state' }, { status: 400 });
    }

    const { clientId, clientSecret } = getGoogleOAuthEnv();
    const redirectUri = `${env.NEXT_PUBLIC_APP_URL}/api/oauth/google/drive/callback`;

    const tokens = await exchangeGoogleAuthCode(code, redirectUri, clientId, clientSecret);
    if (tokens.scope && !hasDriveFileScope(tokens.scope)) {
      return NextResponse.redirect(`${env.NEXT_PUBLIC_APP_URL}/accounts?error=missing_drive_scope`);
    }
    const userInfo = await fetchGoogleUserInfo(tokens.access_token);

    const admin = createAdminSupabaseClient();
    // Leadway uses a single active Google Drive repository per owner; replace any prior Drive account row.
    await admin
      .from('social_accounts')
      .delete()
      .eq('user_id', session.user.id)
      .eq('platform', 'google_drive')
      .neq('platform_account_id', userInfo.sub);

    const expiryIso = new Date(Date.now() + tokens.expires_in * 1000).toISOString();
    const grantedScopes = (tokens.scope ?? GOOGLE_DRIVE_SCOPES).split(/\s+/).filter(Boolean);

    const { data: account, error: upsertErr } = await admin
      .from('social_accounts')
      .upsert(
        {
          user_id: session.user.id,
          platform: 'google_drive',
          account_name: userInfo.name,
          platform_account_id: userInfo.sub,
          username: userInfo.email,
          token_expiry: expiryIso,
          permissions: grantedScopes,
          capabilities: { drive_file: true, resumable_upload: true, picker: true },
          connection_status: 'connected',
          metadata: { email: userInfo.email },
        },
        { onConflict: 'user_id,platform,platform_account_id' },
      )
      .select('id')
      .single();

    if (upsertErr || !account) {
      console.error('[oauth/google/drive/callback] account upsert failed:', redactSensitive(upsertErr));
      return NextResponse.json({ error: 'Failed to save Google Drive account' }, { status: 500 });
    }

    const { error: tokenErr } = await admin.rpc('upsert_social_account_token', {
      p_social_account_id: account.id,
      p_encrypted_access_token: encryptToken(tokens.access_token, env.TOKEN_ENCRYPTION_KEY),
      p_encrypted_refresh_token: tokens.refresh_token
        ? encryptToken(tokens.refresh_token, env.TOKEN_ENCRYPTION_KEY)
        : null,
      p_key_version: 1,
    });

    if (tokenErr) {
      console.error('[oauth/google/drive/callback] token store failed:', redactSensitive(tokenErr));
      return NextResponse.json({ error: 'Failed to store encrypted Drive tokens' }, { status: 500 });
    }

    try {
      await resolveOrCreateRootFolder(session.user.id, tokens.access_token);
    } catch (folderErr) {
      console.error('[oauth/google/drive/callback] root folder init deferred:', redactSensitive(folderErr));
    }

    const response = NextResponse.redirect(`${env.NEXT_PUBLIC_APP_URL}/media?connected=1`);
    response.cookies.delete({
      name: OAUTH_STATE_COOKIE,
      path: '/api/oauth/google/drive/callback',
    });
    return response;
  } catch (err) {
    console.error('[oauth/google/drive/callback] error:', redactSensitive(err));
    return NextResponse.json({ error: 'Google Drive OAuth callback failed' }, { status: 500 });
  }
}
