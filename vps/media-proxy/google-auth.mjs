import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

const ALGORITHM = 'aes-256-gcm';

function decodeKey(keyHex) {
  if (!/^[0-9a-fA-F]{64}$/.test(keyHex ?? '')) {
    throw new Error('TOKEN_ENCRYPTION_KEY must be 64 hex chars');
  }
  return Buffer.from(keyHex, 'hex');
}

export function decryptToken(ciphertext, keyHex) {
  const parts = String(ciphertext).split(':');
  if (parts.length !== 4 || parts[0] !== 'v1') {
    throw new Error('Malformed encrypted token');
  }
  const iv = Buffer.from(parts[1], 'base64');
  const tag = Buffer.from(parts[2], 'base64');
  if (iv.length !== 12 || tag.length !== 16) {
    throw new Error('Invalid encrypted token IV or auth tag length');
  }
  const decipher = createDecipheriv(ALGORITHM, decodeKey(keyHex), iv, { authTagLength: 16 });
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(Buffer.from(parts[3], 'base64')), decipher.final()]).toString('utf8');
}

export function encryptToken(plaintext, keyHex) {
  const iv = randomBytes(12);
  const cipher = createCipheriv(ALGORITHM, decodeKey(keyHex), iv, { authTagLength: 16 });
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  return ['v1', iv.toString('base64'), cipher.getAuthTag().toString('base64'), encrypted.toString('base64')].join(':');
}

export async function supabaseRpc(env, fnName, args, fetchImpl = fetch) {
  const res = await fetchImpl(`${env.SUPABASE_URL.replace(/\/+$/, '')}/rest/v1/rpc/${fnName}`, {
    method: 'POST',
    headers: {
      apikey: env.SUPABASE_SERVICE_ROLE_KEY,
      Authorization: `Bearer ${env.SUPABASE_SERVICE_ROLE_KEY}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify(args),
  });
  if (!res.ok) {
    throw new Error(`Supabase RPC ${fnName} failed (${res.status})`);
  }
  const text = await res.text();
  return text ? JSON.parse(text) : null;
}

export async function updateSocialAccountStatus(env, accountId, patch, fetchImpl = fetch) {
  const res = await fetchImpl(
    `${env.SUPABASE_URL.replace(/\/+$/, '')}/rest/v1/social_accounts?id=eq.${encodeURIComponent(accountId)}`,
    {
      method: 'PATCH',
      headers: {
        apikey: env.SUPABASE_SERVICE_ROLE_KEY,
        Authorization: `Bearer ${env.SUPABASE_SERVICE_ROLE_KEY}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify(patch),
    },
  );
  if (!res.ok) {
    throw new Error(`Supabase social_accounts update failed (${res.status})`);
  }
}

export async function fetchGoogleAccountTokens(accountId, platform, env, fetchImpl = fetch) {
  let targetAccountId = accountId;
  if (!targetAccountId) {
    const res = await fetchImpl(
      `${env.SUPABASE_URL.replace(/\/+$/, '')}/rest/v1/social_accounts?platform=eq.${encodeURIComponent(platform)}&select=id&order=updated_at.desc&limit=1`,
      {
        headers: {
          apikey: env.SUPABASE_SERVICE_ROLE_KEY,
          Authorization: `Bearer ${env.SUPABASE_SERVICE_ROLE_KEY}`,
        },
      },
    );
    const rows = res.ok ? await res.json() : [];
    targetAccountId = rows[0]?.id;
  }
  if (!targetAccountId) {
    throw new Error(`${platform} account not found`);
  }

  const rows = await supabaseRpc(
    env,
    'get_social_account_token',
    { p_social_account_id: targetAccountId },
    fetchImpl,
  );
  const row = Array.isArray(rows) ? rows[0] : rows;
  if (!row?.encrypted_access_token) {
    throw new Error(`${platform} token not found`);
  }

  return {
    accountId: targetAccountId,
    accessToken: decryptToken(row.encrypted_access_token, env.TOKEN_ENCRYPTION_KEY),
    refreshToken: row.encrypted_refresh_token
      ? decryptToken(row.encrypted_refresh_token, env.TOKEN_ENCRYPTION_KEY)
      : null,
  };
}

export async function refreshGoogleAccountToken(accountId, refreshToken, env, fetchImpl = fetch) {
  if (!refreshToken || !env.GOOGLE_CLIENT_ID || !env.GOOGLE_CLIENT_SECRET) {
    const err = new Error('Unable to refresh Google OAuth token');
    err.errorType = 'auth';
    throw err;
  }

  const body = new URLSearchParams({
    refresh_token: refreshToken,
    client_id: env.GOOGLE_CLIENT_ID,
    client_secret: env.GOOGLE_CLIENT_SECRET,
    grant_type: 'refresh_token',
  });
  const res = await fetchImpl('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: body.toString(),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok || !json.access_token) {
    const revoked = json.error === 'invalid_grant';
    await updateSocialAccountStatus(
      env,
      accountId,
      { connection_status: revoked ? 'revoked' : 'expiring' },
      fetchImpl,
    ).catch(() => {});
    const err = new Error(
      revoked
        ? 'Google token revoked (invalid_grant)'
        : `Google token refresh failed (${res.status})`,
    );
    err.errorType = revoked ? 'auth' : 'transient';
    throw err;
  }

  const expiresInSec = Number(json.expires_in) || 3600;
  const newExpiry = new Date(Date.now() + expiresInSec * 1000).toISOString();
  await supabaseRpc(
    env,
    'upsert_social_account_token',
    {
      p_social_account_id: accountId,
      p_encrypted_access_token: encryptToken(json.access_token, env.TOKEN_ENCRYPTION_KEY),
      p_encrypted_refresh_token: null,
      p_key_version: 1,
    },
    fetchImpl,
  );
  await updateSocialAccountStatus(
    env,
    accountId,
    { token_expiry: newExpiry, connection_status: 'connected' },
    fetchImpl,
  );
  return json.access_token;
}
