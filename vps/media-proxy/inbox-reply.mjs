import {
  fetchGoogleAccountTokens,
  refreshGoogleAccountToken,
} from './google-auth.mjs';
import {
  callMetaGraph,
  fetchMetaAccountCredentials,
  getMetaGraphVersion,
  makeSourceError,
  scrubLogText,
} from './meta-auth.mjs';
import {
  requireSupabaseEnv,
  supabaseRest,
  upsertMessages,
} from './inbox-sync.mjs';

const MAX_REPLY_CHARS = 2000;

async function sendYouTubeReply(acc, parentId, cleanText, env, fetchImpl) {
  const creds = await fetchGoogleAccountTokens(acc.id, 'youtube', env, fetchImpl);
  let token = creds.accessToken;

  const postComment = (tok) =>
    fetchImpl('https://youtube.googleapis.com/youtube/v3/comments?part=snippet', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${tok}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        snippet: {
          parentId,
          textOriginal: cleanText,
        },
      }),
    });

  let res = await postComment(token);
  if (res.status === 401 && creds.refreshToken) {
    token = await refreshGoogleAccountToken(creds.accountId, creds.refreshToken, env, fetchImpl);
    res = await postComment(token);
  }

  const raw = await res.text().catch(() => '');
  let parsed = null;
  try {
    parsed = raw ? JSON.parse(raw) : null;
  } catch {
    parsed = null;
  }

  if (!res.ok || !parsed?.id) {
    const reason = parsed?.error?.errors?.[0]?.reason;
    if (res.status === 403 && (reason === 'insufficientPermissions' || reason === 'forbidden')) {
      throw makeSourceError(
        'YouTube comment reply forbidden — reconnect YouTube with comment permission (youtube.force-ssl).',
        'auth',
        'youtube',
      );
    }
    const apiMessage = parsed?.error?.message || raw.slice(0, 200) || 'unknown';
    const detail = scrubLogText(reason ? `${reason}: ${apiMessage}` : apiMessage);
    const errorType =
      res.status === 401
        ? 'auth'
        : res.status === 429 || reason === 'quotaExceeded' || reason === 'rateLimitExceeded'
          ? 'rate_limit'
          : res.status >= 500
            ? 'transient'
            : 'permanent';
    throw makeSourceError(`YouTube reply failed (${res.status}): ${detail}`, errorType, 'youtube');
  }

  return String(parsed.id);
}

export async function sendInboxReply({
  conversationId,
  userId,
  messageText,
  env = process.env,
  fetchImpl = fetch,
}) {
  if (!conversationId || typeof conversationId !== 'string') {
    throw makeSourceError('conversationId is required', 'permanent', 'validation');
  }
  if (!userId || typeof userId !== 'string') {
    throw makeSourceError('userId is required', 'permanent', 'validation');
  }
  const cleanText = String(messageText ?? '').trim();
  if (cleanText.length < 1 || cleanText.length > MAX_REPLY_CHARS) {
    throw makeSourceError(
      `messageText must be between 1 and ${MAX_REPLY_CHARS} characters`,
      'permanent',
      'validation',
    );
  }

  requireSupabaseEnv(env, { needEncryption: true });

  const convRows = await supabaseRest(
    env,
    `conversations?id=eq.${encodeURIComponent(conversationId)}&user_id=eq.${encodeURIComponent(userId)}&select=*&limit=1`,
    { fetchImpl },
  );
  const conv = Array.isArray(convRows) ? convRows[0] : null;
  if (!conv) {
    throw makeSourceError('Conversation not found', 'permanent', 'validation');
  }

  const accRows = await supabaseRest(
    env,
    `social_accounts?id=eq.${encodeURIComponent(conv.social_account_id)}&select=*&limit=1`,
    { fetchImpl },
  );
  const acc = Array.isArray(accRows) ? accRows[0] : null;
  if (!acc) {
    throw makeSourceError('Connected social account not found', 'permanent', 'validation');
  }

  if (conv.conversation_type === 'dm') {
    throw makeSourceError(
      'Direct message replies are not supported yet (requires Meta Send API and Advanced Access).',
      'permanent',
      'validation',
    );
  }

  if (!conv.can_reply) {
    throw makeSourceError(
      conv.limitation_note || 'Replies are not supported on this conversation.',
      'permanent',
      'validation',
    );
  }

  let platformMessageId;
  if (conv.platform === 'youtube') {
    platformMessageId = await sendYouTubeReply(
      acc,
      conv.platform_conversation_id,
      cleanText,
      env,
      fetchImpl,
    );
  } else if (conv.platform === 'facebook') {
    const creds = await fetchMetaAccountCredentials(acc.id, 'facebook', env, fetchImpl);
    const v = getMetaGraphVersion(env);
    const res = await callMetaGraph(
      `https://graph.facebook.com/${v}/${encodeURIComponent(conv.platform_conversation_id)}/comments`,
      {
        method: 'POST',
        token: creds.accessToken,
        body: { message: cleanText },
        formUrlEncoded: true,
        errorSource: 'facebook',
        fetchImpl,
      },
    );
    platformMessageId = res?.id ? String(res.id) : '';
  } else if (conv.platform === 'instagram') {
    const creds = await fetchMetaAccountCredentials(acc.id, 'instagram', env, fetchImpl);
    const v = getMetaGraphVersion(env);
    const res = await callMetaGraph(
      `https://graph.facebook.com/${v}/${encodeURIComponent(conv.platform_conversation_id)}/replies`,
      {
        method: 'POST',
        token: creds.accessToken,
        body: { message: cleanText },
        formUrlEncoded: true,
        errorSource: 'instagram',
        fetchImpl,
      },
    );
    platformMessageId = res?.id ? String(res.id) : '';
  } else {
    throw makeSourceError(
      `Replies are not supported for platform: ${conv.platform}`,
      'permanent',
      'validation',
    );
  }

  if (!platformMessageId) {
    throw makeSourceError(
      'Platform did not return a reply message ID',
      'transient',
      conv.platform,
    );
  }

  const nowIso = new Date().toISOString();
  try {
    const savedMessages = await upsertMessages(
      env,
      [
        {
          user_id: userId,
          conversation_id: conv.id,
          platform_message_id: platformMessageId,
          sender_id: acc.platform_account_id ?? null,
          sender_name: acc.account_name ?? null,
          message_text: cleanText,
          attachment_metadata: {},
          direction: 'outbound',
          message_timestamp: nowIso,
        },
      ],
      { fetchImpl },
    );

    await supabaseRest(env, `conversations?id=eq.${encodeURIComponent(conv.id)}`, {
      method: 'PATCH',
      body: {
        is_answered: true,
        read_status: true,
        last_message_at: nowIso,
      },
      fetchImpl,
    });

    return {
      ok: true,
      platformMessageId,
      message: savedMessages[0] ?? null,
    };
  } catch (err) {
    console.error(
      '[leadway-media-proxy] inbox-reply post-send DB save failed:',
      scrubLogText(err instanceof Error ? err.message : String(err)),
    );
    return {
      ok: true,
      platformMessageId,
      message: null,
      warning: 'Reply posted externally; local save failed — run Sync Now.',
    };
  }
}
