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

const SUPPORTED_PLATFORMS = new Set(['youtube', 'facebook', 'instagram']);
const YT_FORCE_SSL = 'https://www.googleapis.com/auth/youtube.force-ssl';
const YT_FULL_SCOPE = 'https://www.googleapis.com/auth/youtube';

export function normalizeTimestamp(raw) {
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    return new Date(raw < 1e12 ? raw * 1000 : raw).toISOString();
  }
  if (typeof raw === 'string' && raw.trim()) {
    const trimmed = raw.trim();
    if (/^\d+$/.test(trimmed)) {
      const n = Number(trimmed);
      return new Date(n < 1e12 ? n * 1000 : n).toISOString();
    }
    const ms = Date.parse(trimmed);
    if (Number.isFinite(ms)) return new Date(ms).toISOString();
  }
  return new Date().toISOString();
}

export function requireSupabaseEnv(env, { needEncryption = false } = {}) {
  if (
    !env?.SUPABASE_URL ||
    !env?.SUPABASE_SERVICE_ROLE_KEY ||
    (needEncryption && !env?.TOKEN_ENCRYPTION_KEY)
  ) {
    throw makeSourceError(
      'Media proxy Supabase/encryption env not configured',
      'transient',
      'proxy',
    );
  }
}

export async function supabaseRest(
  env,
  pathAndQuery,
  { method = 'GET', body, headers = {}, fetchImpl = fetch } = {},
) {
  requireSupabaseEnv(env);
  const url = `${env.SUPABASE_URL.replace(/\/+$/, '')}/rest/v1/${pathAndQuery.replace(/^\/+/, '')}`;
  const reqHeaders = {
    apikey: env.SUPABASE_SERVICE_ROLE_KEY,
    Authorization: `Bearer ${env.SUPABASE_SERVICE_ROLE_KEY}`,
    ...headers,
  };
  const init = { method, headers: reqHeaders };
  if (body !== undefined) {
    reqHeaders['content-type'] = 'application/json';
    init.body = JSON.stringify(body);
  }

  const res = await fetchImpl(url, init);
  const raw = await res.text().catch(() => '');
  if (!res.ok) {
    throw makeSourceError(
      `Supabase REST ${method} failed (${res.status}): ${scrubLogText(raw.slice(0, 200))}`,
      res.status >= 500 ? 'transient' : 'permanent',
      'proxy',
    );
  }
  return raw ? JSON.parse(raw) : null;
}

export async function upsertConversation(
  env,
  row,
  { latestDirection = 'inbound', preserveAuthor = false, fetchImpl = fetch } = {},
) {
  const existingRows = await supabaseRest(
    env,
    `conversations?social_account_id=eq.${encodeURIComponent(row.social_account_id)}&platform_conversation_id=eq.${encodeURIComponent(row.platform_conversation_id)}&select=id,last_message_at,read_status,is_answered,sender_id,sender_name,associated_post_url&limit=1`,
    { fetchImpl },
  );
  const existing = Array.isArray(existingRows) ? existingRows[0] : null;

  const existingTs = existing?.last_message_at ? Date.parse(existing.last_message_at) : NaN;
  const newTs = row.last_message_at ? Date.parse(row.last_message_at) : NaN;
  const hasNewer = Number.isFinite(newTs) && (!Number.isFinite(existingTs) || newTs > existingTs);
  const hasSameTs = Number.isFinite(newTs) && Number.isFinite(existingTs) && newTs === existingTs;

  let readStatus;
  if (existing) {
    readStatus =
      hasNewer && latestDirection === 'inbound' ? false : Boolean(existing.read_status);
  } else {
    readStatus = latestDirection === 'outbound';
  }

  const effectiveLastMessageAt = existing
    ? hasNewer
      ? row.last_message_at
      : (existing.last_message_at ?? row.last_message_at ?? null)
    : (row.last_message_at ?? null);

  const senderId = existing
    ? preserveAuthor || !row.sender_id
      ? (existing.sender_id ?? row.sender_id ?? null)
      : row.sender_id
    : (row.sender_id ?? null);

  const senderName = existing
    ? preserveAuthor || !row.sender_name
      ? (existing.sender_name ?? row.sender_name ?? null)
      : row.sender_name
    : (row.sender_name ?? null);

  const associatedPostUrl = existing
    ? (row.associated_post_url ?? existing.associated_post_url ?? null)
    : (row.associated_post_url ?? null);

  const isAnswered =
    !existing || hasNewer || hasSameTs ? Boolean(row.is_answered) : Boolean(existing.is_answered);

  const payload = {
    user_id: row.user_id,
    platform: row.platform,
    social_account_id: row.social_account_id,
    platform_conversation_id: row.platform_conversation_id,
    sender_id: senderId,
    sender_name: senderName,
    conversation_type: row.conversation_type,
    associated_post_id: row.associated_post_id ?? null,
    associated_post_url: associatedPostUrl,
    last_message_at: effectiveLastMessageAt,
    read_status: readStatus,
    is_answered: isAnswered,
    can_reply: Boolean(row.can_reply),
    limitation_note: row.limitation_note ?? null,
  };

  const saved = await supabaseRest(
    env,
    'conversations?on_conflict=social_account_id,platform_conversation_id',
    {
      method: 'POST',
      headers: { Prefer: 'resolution=merge-duplicates,return=representation' },
      body: payload,
      fetchImpl,
    },
  );
  return Array.isArray(saved) ? saved[0] : saved;
}

export async function upsertMessages(env, rows, { fetchImpl = fetch } = {}) {
  if (!Array.isArray(rows) || rows.length === 0) return [];
  const saved = await supabaseRest(
    env,
    'messages?on_conflict=conversation_id,platform_message_id',
    {
      method: 'POST',
      headers: { Prefer: 'resolution=merge-duplicates,return=representation' },
      body: rows,
      fetchImpl,
    },
  );
  return Array.isArray(saved) ? saved : saved ? [saved] : [];
}

async function callMetaGraphWithStatus(url, opts) {
  let httpStatus = 0;
  let metaCode = null;
  const baseFetch = opts.fetchImpl || fetch;
  const wrappedFetch = async (u, init) => {
    const res = await baseFetch(u, init);
    httpStatus = res.status;
    if (!res.ok) {
      try {
        const cloned = typeof res.clone === 'function' ? res.clone() : null;
        const parsed = cloned ? await cloned.json().catch(() => null) : null;
        metaCode = parsed?.error?.code ?? null;
      } catch {
        metaCode = null;
      }
    }
    return res;
  };
  try {
    return await callMetaGraph(url, { ...opts, fetchImpl: wrappedFetch });
  } catch (err) {
    if (err && typeof err === 'object') {
      err.httpStatus = httpStatus;
      err.metaCode = metaCode;
    }
    throw err;
  }
}

function isMetaPermissionError(err) {
  if (!err || typeof err !== 'object') return false;
  if (err.metaCode === 10 || err.metaCode === 200 || err.httpStatus === 403) return true;
  const msg = String(err.message || '');
  return /\(403\)|\(#(?:10|200)\)|permission|pages_read_user_content|instagram_manage_comments/i.test(
    msg,
  );
}

async function persistThread({ env, fetchImpl, conversationRow, messages }) {
  const sorted = [...messages].sort(
    (a, b) => Date.parse(a.message_timestamp) - Date.parse(b.message_timestamp),
  );
  const latest = sorted[sorted.length - 1];
  const savedConv = await upsertConversation(
    env,
    {
      ...conversationRow,
      last_message_at: latest?.message_timestamp ?? conversationRow.last_message_at ?? null,
      is_answered: latest ? latest.direction === 'outbound' : false,
    },
    { latestDirection: latest?.direction ?? 'inbound', fetchImpl },
  );

  if (!savedConv?.id) {
    return { conversations: 0, messages: 0 };
  }

  const msgRows = sorted.map((m) => ({
    user_id: conversationRow.user_id,
    conversation_id: savedConv.id,
    platform_message_id: m.platform_message_id,
    sender_id: m.sender_id ?? null,
    sender_name: m.sender_name ?? null,
    message_text: m.message_text ?? '',
    attachment_metadata: m.attachment_metadata ?? {},
    direction: m.direction,
    message_timestamp: m.message_timestamp,
  }));

  const savedMsgs = await upsertMessages(env, msgRows, { fetchImpl });
  return { conversations: 1, messages: savedMsgs.length };
}

async function syncYouTubeAccount(acc, env, fetchImpl) {
  const creds = await fetchGoogleAccountTokens(acc.id, 'youtube', env, fetchImpl);
  let token = creds.accessToken;
  const url = `https://youtube.googleapis.com/youtube/v3/commentThreads?part=snippet,replies&allThreadsRelatedToChannelId=${encodeURIComponent(acc.platform_account_id)}&order=time&maxResults=25`;

  const doFetch = (tok) =>
    fetchImpl(url, { headers: { Authorization: `Bearer ${tok}` } });

  let res = await doFetch(token);
  if (res.status === 401 && creds.refreshToken) {
    token = await refreshGoogleAccountToken(creds.accountId, creds.refreshToken, env, fetchImpl);
    res = await doFetch(token);
  }
  if (!res.ok) {
    const raw = await res.text().catch(() => '');
    let parsed = null;
    try {
      parsed = raw ? JSON.parse(raw) : null;
    } catch {
      parsed = null;
    }
    if (parsed?.error?.errors?.[0]?.reason === 'commentsDisabled') {
      return {
        synced: true,
        upsertedConversations: 0,
        upsertedMessages: 0,
        warnings: ['YouTube comments are disabled on this channel.'],
      };
    }
    throw makeSourceError(
      `YouTube commentThreads failed (${res.status}): ${scrubLogText(raw.slice(0, 200))}`,
      res.status === 401 || res.status === 403 ? 'auth' : res.status === 429 ? 'rate_limit' : 'transient',
      'youtube',
    );
  }

  const data = await res.json().catch(() => ({}));
  const items = Array.isArray(data?.items) ? data.items : [];
  const perms = Array.isArray(acc.permissions) ? acc.permissions : [];
  const hasForceSsl =
    perms.length === 0 || perms.includes(YT_FORCE_SSL) || perms.includes(YT_FULL_SCOPE);

  let upsertedConversations = 0;
  let upsertedMessages = 0;

  for (const item of items) {
    const top = item?.snippet?.topLevelComment;
    if (!top?.id) continue;

    const topSnippet = top.snippet ?? {};
    const videoId = item?.snippet?.videoId || topSnippet.videoId || null;
    const rawComments = [top, ...(Array.isArray(item?.replies?.comments) ? item.replies.comments : [])];
    const normalized = rawComments
      .filter((c) => c?.id)
      .map((c) => {
        const s = c.snippet ?? {};
        const authorChannelId = s.authorChannelId?.value ? String(s.authorChannelId.value) : null;
        return {
          platform_message_id: String(c.id),
          sender_id: authorChannelId,
          sender_name: s.authorDisplayName ? String(s.authorDisplayName) : null,
          message_text: String(s.textOriginal ?? s.textDisplay ?? ''),
          message_timestamp: normalizeTimestamp(s.publishedAt ?? s.updatedAt),
          direction:
            authorChannelId && authorChannelId === acc.platform_account_id
              ? 'outbound'
              : 'inbound',
        };
      });

    if (normalized.length === 0) continue;

    const canReply = Boolean(item?.snippet?.canReply !== false && hasForceSsl);
    const limitationNote = !hasForceSsl
      ? 'Reconnect YouTube with comment permission (youtube.force-ssl) to reply.'
      : item?.snippet?.canReply === false
        ? 'Replies are disabled on this YouTube thread.'
        : null;

    const counts = await persistThread({
      env,
      fetchImpl,
      conversationRow: {
        user_id: acc.user_id,
        platform: 'youtube',
        social_account_id: acc.id,
        platform_conversation_id: String(top.id),
        sender_id: topSnippet.authorChannelId?.value ? String(topSnippet.authorChannelId.value) : null,
        sender_name: topSnippet.authorDisplayName ? String(topSnippet.authorDisplayName) : null,
        conversation_type: 'comment',
        associated_post_id: videoId,
        associated_post_url: videoId
          ? `https://www.youtube.com/watch?v=${encodeURIComponent(videoId)}`
          : null,
        can_reply: canReply,
        limitation_note: limitationNote,
      },
      messages: normalized,
    });
    upsertedConversations += counts.conversations;
    upsertedMessages += counts.messages;
  }

  return { synced: true, upsertedConversations, upsertedMessages, warnings: [] };
}

async function syncFacebookAccount(acc, env, fetchImpl) {
  const creds = await fetchMetaAccountCredentials(acc.id, 'facebook', env, fetchImpl);
  const v = getMetaGraphVersion(env);
  const posts = await supabaseRest(
    env,
    `post_platforms?social_account_id=eq.${encodeURIComponent(acc.id)}&publishing_status=eq.published&select=published_post_id,published_url&order=published_at.desc&limit=10`,
    { fetchImpl },
  );

  let upsertedConversations = 0;
  let upsertedMessages = 0;
  const warnings = [];
  const canReply = acc.capabilities?.comments_reply === true;
  const limitationNote = canReply
    ? null
    : 'Reconnect Meta on Connected Accounts to grant Facebook comment reply permission (pages_manage_engagement).';

  for (const post of Array.isArray(posts) ? posts : []) {
    const postId = post?.published_post_id;
    if (!postId) continue;

    let data;
    try {
      data = await callMetaGraphWithStatus(
        `https://graph.facebook.com/${v}/${encodeURIComponent(postId)}/comments?fields=id,from{id,name},message,created_time,comments{id,from{id,name},message,created_time}&order=reverse_chronological&limit=25`,
        { token: creds.accessToken, errorSource: 'facebook', fetchImpl },
      );
    } catch (err) {
      if (isMetaPermissionError(err) || err?.errorType === 'auth') {
        warnings.push(
          isMetaPermissionError(err)
            ? `Facebook (${acc.account_name || acc.id}): Facebook comments require pages_read_user_content / pages_manage_engagement`
            : `Facebook (${acc.account_name || acc.id}): ${scrubLogText(err instanceof Error ? err.message : String(err))}`,
        );
        return { synced: false, upsertedConversations, upsertedMessages, warnings };
      }
      warnings.push(
        `Facebook (${acc.account_name || acc.id}) post ${postId}: ${scrubLogText(err instanceof Error ? err.message : String(err))}`,
      );
      continue;
    }

    const comments = Array.isArray(data?.data) ? data.data : [];
    for (const c of comments) {
      if (!c?.id) continue;
      const replies = Array.isArray(c?.comments?.data) ? c.comments.data : [];
      const normalized = [c, ...replies]
        .filter((item) => item?.id)
        .map((item) => {
          const senderId = item?.from?.id ? String(item.from.id) : null;
          return {
            platform_message_id: String(item.id),
            sender_id: senderId,
            sender_name: item?.from?.name ? String(item.from.name) : null,
            message_text: String(item.message ?? ''),
            message_timestamp: normalizeTimestamp(item.created_time),
            direction:
              senderId && senderId === acc.platform_account_id ? 'outbound' : 'inbound',
          };
        });

      if (normalized.length === 0) continue;

      const counts = await persistThread({
        env,
        fetchImpl,
        conversationRow: {
          user_id: acc.user_id,
          platform: 'facebook',
          social_account_id: acc.id,
          platform_conversation_id: String(c.id),
          sender_id: c?.from?.id ? String(c.from.id) : null,
          sender_name: c?.from?.name ? String(c.from.name) : null,
          conversation_type: 'comment',
          associated_post_id: String(postId),
          associated_post_url:
            post.published_url || `https://www.facebook.com/${encodeURIComponent(postId)}`,
          can_reply: canReply,
          limitation_note: limitationNote,
        },
        messages: normalized,
      });
      upsertedConversations += counts.conversations;
      upsertedMessages += counts.messages;
    }
  }

  return { synced: true, upsertedConversations, upsertedMessages, warnings };
}

async function syncInstagramAccount(acc, env, fetchImpl) {
  const creds = await fetchMetaAccountCredentials(acc.id, 'instagram', env, fetchImpl);
  const v = getMetaGraphVersion(env);
  const warnings = [];
  let mediaItems = [];

  try {
    const mediaRes = await callMetaGraphWithStatus(
      `https://graph.facebook.com/${v}/${encodeURIComponent(acc.platform_account_id)}/media?fields=id,permalink&limit=10`,
      { token: creds.accessToken, errorSource: 'instagram', fetchImpl },
    );
    mediaItems = Array.isArray(mediaRes?.data) ? mediaRes.data : [];
  } catch (err) {
    if (isMetaPermissionError(err)) {
      warnings.push(
        `Instagram (${acc.account_name || acc.id}): Instagram comments require instagram_manage_comments permission.`,
      );
    } else {
      throw err;
    }
  }

  if (mediaItems.length === 0) {
    const published = await supabaseRest(
      env,
      `post_platforms?social_account_id=eq.${encodeURIComponent(acc.id)}&publishing_status=eq.published&select=published_post_id,published_url&order=published_at.desc&limit=10`,
      { fetchImpl },
    );
    mediaItems = (Array.isArray(published) ? published : [])
      .filter((r) => r?.published_post_id)
      .map((r) => ({ id: r.published_post_id, permalink: r.published_url || null }));
    if (mediaItems.length === 0 && warnings.length > 0) {
      return { synced: false, upsertedConversations: 0, upsertedMessages: 0, warnings };
    }
  }

  const accUsername = String(acc.username || '')
    .trim()
    .replace(/^@/, '')
    .toLowerCase();
  const canReply = acc.capabilities?.comments_reply === true;
  const limitationNote = canReply
    ? null
    : 'Reconnect Meta on Connected Accounts to grant Instagram comment reply permission (instagram_manage_comments).';

  let upsertedConversations = 0;
  let upsertedMessages = 0;

  for (const media of mediaItems) {
    const mediaId = media?.id;
    if (!mediaId) continue;

    let data;
    try {
      data = await callMetaGraphWithStatus(
        `https://graph.facebook.com/${v}/${encodeURIComponent(mediaId)}/comments?fields=id,username,text,timestamp,replies{id,username,text,timestamp}&limit=25`,
        { token: creds.accessToken, errorSource: 'instagram', fetchImpl },
      );
    } catch (err) {
      if (isMetaPermissionError(err) || err?.errorType === 'auth') {
        warnings.push(
          isMetaPermissionError(err)
            ? `Instagram (${acc.account_name || acc.id}): Instagram comments require instagram_manage_comments permission.`
            : `Instagram (${acc.account_name || acc.id}): ${scrubLogText(err instanceof Error ? err.message : String(err))}`,
        );
        return { synced: false, upsertedConversations, upsertedMessages, warnings };
      }
      warnings.push(
        `Instagram (${acc.account_name || acc.id}) media ${mediaId}: ${scrubLogText(err instanceof Error ? err.message : String(err))}`,
      );
      continue;
    }

    const comments = Array.isArray(data?.data) ? data.data : [];
    for (const c of comments) {
      if (!c?.id) continue;
      const replies = Array.isArray(c?.replies?.data) ? c.replies.data : [];
      const normalized = [c, ...replies]
        .filter((item) => item?.id)
        .map((item) => {
          const uname = item?.username ? String(item.username).trim().replace(/^@/, '') : null;
          const isSelf = Boolean(accUsername && uname && uname.toLowerCase() === accUsername);
          return {
            platform_message_id: String(item.id),
            sender_id: uname,
            sender_name: uname,
            message_text: String(item.text ?? ''),
            message_timestamp: normalizeTimestamp(item.timestamp),
            direction: isSelf ? 'outbound' : 'inbound',
          };
        });

      if (normalized.length === 0) continue;

      const topUsername = c?.username ? String(c.username).trim().replace(/^@/, '') : null;
      const counts = await persistThread({
        env,
        fetchImpl,
        conversationRow: {
          user_id: acc.user_id,
          platform: 'instagram',
          social_account_id: acc.id,
          platform_conversation_id: String(c.id),
          sender_id: topUsername,
          sender_name: topUsername,
          conversation_type: 'comment',
          associated_post_id: String(mediaId),
          associated_post_url: media.permalink || null,
          can_reply: canReply,
          limitation_note: limitationNote,
        },
        messages: normalized,
      });
      upsertedConversations += counts.conversations;
      upsertedMessages += counts.messages;
    }
  }

  return { synced: true, upsertedConversations, upsertedMessages, warnings };
}

export async function syncUnifiedInbox({
  accountId,
  platform,
  userId,
  env = process.env,
  fetchImpl = fetch,
} = {}) {
  requireSupabaseEnv(env, { needEncryption: true });

  if (platform && !SUPPORTED_PLATFORMS.has(platform)) {
    throw makeSourceError(`Unsupported inbox sync platform: ${platform}`, 'permanent', 'validation');
  }

  const params = [
    'select=id,user_id,platform,platform_account_id,account_name,username,permissions,capabilities',
    'connection_status=in.(connected,expiring)',
    platform
      ? `platform=eq.${encodeURIComponent(platform)}`
      : 'platform=in.(youtube,facebook,instagram)',
  ];
  if (accountId) {
    params.push(`id=eq.${encodeURIComponent(accountId)}`);
  }
  if (userId) {
    params.push(`user_id=eq.${encodeURIComponent(userId)}`);
  }

  const accounts = await supabaseRest(env, `social_accounts?${params.join('&')}`, { fetchImpl });

  let syncedAccounts = 0;
  let upsertedConversations = 0;
  let upsertedMessages = 0;
  const warnings = [];

  for (const acc of Array.isArray(accounts) ? accounts : []) {
    try {
      let res;
      if (acc.platform === 'youtube') {
        res = await syncYouTubeAccount(acc, env, fetchImpl);
      } else if (acc.platform === 'facebook') {
        res = await syncFacebookAccount(acc, env, fetchImpl);
      } else if (acc.platform === 'instagram') {
        res = await syncInstagramAccount(acc, env, fetchImpl);
      } else {
        continue;
      }

      if (res.synced) syncedAccounts += 1;
      upsertedConversations += res.upsertedConversations;
      upsertedMessages += res.upsertedMessages;
      warnings.push(...res.warnings);
    } catch (err) {
      warnings.push(
        `${acc.platform} (${acc.account_name || acc.id}): ${scrubLogText(err instanceof Error ? err.message : String(err))}`,
      );
    }
  }

  return {
    ok: true,
    syncedAccounts,
    upsertedConversations,
    upsertedMessages,
    warnings,
  };
}
