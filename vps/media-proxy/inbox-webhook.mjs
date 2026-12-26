import {
  normalizeTimestamp,
  requireSupabaseEnv,
  supabaseRest,
  upsertConversation,
  upsertMessages,
} from './inbox-sync.mjs';
import { scrubLogText } from './meta-auth.mjs';

const DM_LIMITATION_NOTE =
  'Meta Standard Access does not allow replying to public follower DMs until App Review (Advanced Access) is approved.';

async function markWebhookEvent(env, webhookEventId, status, fetchImpl, errorMessage = null) {
  if (!webhookEventId) return;
  const body = {
    processing_status: status,
    processed_at: new Date().toISOString(),
  };
  if (errorMessage !== null) {
    body.error_message = errorMessage;
  }
  await supabaseRest(env, `webhook_events?id=eq.${encodeURIComponent(webhookEventId)}`, {
    method: 'PATCH',
    body,
    fetchImpl,
  });
}

export async function processMetaInboxWebhook({
  webhookEventId,
  platform,
  eventType,
  event,
  env = process.env,
  fetchImpl = fetch,
}) {
  requireSupabaseEnv(env);

  try {
    const entryId = event?.entryId ? String(event.entryId) : '';
    if (!platform || !entryId) {
      await markWebhookEvent(env, webhookEventId, 'ignored', fetchImpl);
      return { ok: true, status: 'ignored' };
    }

    const accRows = await supabaseRest(
      env,
      `social_accounts?platform=eq.${encodeURIComponent(platform)}&platform_account_id=eq.${encodeURIComponent(entryId)}&select=id,user_id,platform,platform_account_id,account_name,username,capabilities&limit=1`,
      { fetchImpl },
    );
    const acc = Array.isArray(accRows) ? accRows[0] : null;
    if (!acc) {
      await markWebhookEvent(env, webhookEventId, 'ignored', fetchImpl);
      return { ok: true, status: 'ignored' };
    }

    if (event?.kind === 'change') {
      const field = event.field || event.change?.field || eventType;
      const value = event.value || event.change?.value || {};
      const isCommentChange =
        field === 'comments' || (field === 'feed' && value?.item === 'comment');

      if (!isCommentChange) {
        await markWebhookEvent(env, webhookEventId, 'ignored', fetchImpl);
        return { ok: true, status: 'ignored' };
      }

      const commentId = String(value.comment_id || value.id || '').trim();
      if (value?.verb === 'remove') {
        if (commentId) {
          await supabaseRest(
            env,
            `messages?user_id=eq.${encodeURIComponent(acc.user_id)}&platform_message_id=eq.${encodeURIComponent(commentId)}`,
            {
              method: 'PATCH',
              body: { message_text: '[Comment removed on Facebook]' },
              fetchImpl,
            },
          );
        }
        await markWebhookEvent(env, webhookEventId, 'processed', fetchImpl);
        return { ok: true, status: 'processed' };
      }

      if (!commentId) {
        await markWebhookEvent(env, webhookEventId, 'ignored', fetchImpl);
        return { ok: true, status: 'ignored' };
      }

      const postId = value.post_id || value.media_id || value.media?.id || null;
      const rawParentId = value.parent_id ? String(value.parent_id) : null;
      const conversationPlatformId =
        rawParentId && rawParentId !== String(postId || '') ? rawParentId : commentId;

      const senderId = value.from?.id
        ? String(value.from.id)
        : value.from?.username || value.username
          ? String(value.from?.username || value.username).trim().replace(/^@/, '')
          : null;
      const senderName =
        value.from?.name || value.from?.username || value.username
          ? String(value.from?.name || value.from?.username || value.username)
              .trim()
              .replace(/^@/, '')
          : null;

      const accUsername = String(acc.username || '')
        .trim()
        .replace(/^@/, '')
        .toLowerCase();
      const commentUsername = String(value.from?.username || value.username || '')
        .trim()
        .replace(/^@/, '')
        .toLowerCase();
      const isSelf =
        Boolean(senderId && senderId === acc.platform_account_id) ||
        Boolean(
          platform === 'instagram' &&
            accUsername &&
            commentUsername &&
            commentUsername === accUsername,
        );
      const direction = isSelf ? 'outbound' : 'inbound';
      const messageTimestamp = normalizeTimestamp(
        value.created_time ?? value.timestamp ?? event.time,
      );
      const canReply = acc.capabilities?.comments_reply === true;
      const limitationNote = canReply
        ? null
        : platform === 'instagram'
          ? 'Reconnect Meta on Connected Accounts to grant Instagram comment reply permission (instagram_manage_comments).'
          : 'Reconnect Meta on Connected Accounts to grant Facebook comment reply permission (pages_manage_engagement).';

      const savedConv = await upsertConversation(
        env,
        {
          user_id: acc.user_id,
          platform: acc.platform,
          social_account_id: acc.id,
          platform_conversation_id: conversationPlatformId,
          sender_id: senderId,
          sender_name: senderName,
          conversation_type: 'comment',
          associated_post_id: postId ? String(postId) : null,
          associated_post_url: null,
          last_message_at: messageTimestamp,
          is_answered: direction === 'outbound',
          can_reply: canReply,
          limitation_note: limitationNote,
        },
        {
          latestDirection: direction,
          preserveAuthor: conversationPlatformId !== commentId || isSelf,
          fetchImpl,
        },
      );

      if (savedConv?.id) {
        await upsertMessages(
          env,
          [
            {
              user_id: acc.user_id,
              conversation_id: savedConv.id,
              platform_message_id: commentId,
              sender_id: senderId,
              sender_name: senderName,
              message_text: String(value.message ?? value.text ?? ''),
              attachment_metadata: {},
              direction,
              message_timestamp: messageTimestamp,
            },
          ],
          { fetchImpl },
        );
      }

      await markWebhookEvent(env, webhookEventId, 'processed', fetchImpl);
      return { ok: true, status: 'processed' };
    }

    if (event?.kind === 'messaging' && event?.messaging?.message) {
      const messaging = event.messaging;
      const msg = messaging.message;
      const senderId = messaging.sender?.id ? String(messaging.sender.id) : null;
      const recipientId = messaging.recipient?.id ? String(messaging.recipient.id) : null;
      const isEcho =
        msg.is_echo === true || Boolean(senderId && senderId === acc.platform_account_id);
      const direction = isEcho ? 'outbound' : 'inbound';
      const peerId = isEcho
        ? recipientId || senderId || 'unknown'
        : senderId || recipientId || 'unknown';
      const platformConversationId = messaging.threadId
        ? String(messaging.threadId)
        : `dm:${peerId}`;
      const platformMessageId = String(
        msg.mid || msg.id || `msg_${messaging.timestamp || Date.now()}`,
      );
      const messageTimestamp = normalizeTimestamp(messaging.timestamp ?? event.time);
      const canReply = acc.capabilities?.dms_public_followers === true;
      const limitationNote = canReply ? null : DM_LIMITATION_NOTE;
      const senderName =
        messaging.sender?.name || messaging.sender?.username
          ? String(messaging.sender?.name || messaging.sender?.username)
          : null;

      const savedConv = await upsertConversation(
        env,
        {
          user_id: acc.user_id,
          platform: acc.platform,
          social_account_id: acc.id,
          platform_conversation_id: platformConversationId,
          sender_id: peerId,
          sender_name: isEcho ? null : senderName,
          conversation_type: 'dm',
          associated_post_id: null,
          associated_post_url: null,
          last_message_at: messageTimestamp,
          is_answered: direction === 'outbound',
          can_reply: canReply,
          limitation_note: limitationNote,
        },
        { latestDirection: direction, preserveAuthor: isEcho, fetchImpl },
      );

      if (savedConv?.id) {
        await upsertMessages(
          env,
          [
            {
              user_id: acc.user_id,
              conversation_id: savedConv.id,
              platform_message_id: platformMessageId,
              sender_id: senderId,
              sender_name: isEcho ? (acc.account_name ?? null) : senderName,
              message_text: String(msg.text ?? ''),
              attachment_metadata: Array.isArray(msg.attachments)
                ? { attachments: msg.attachments }
                : {},
              direction,
              message_timestamp: messageTimestamp,
            },
          ],
          { fetchImpl },
        );
      }

      await markWebhookEvent(env, webhookEventId, 'processed', fetchImpl);
      return { ok: true, status: 'processed' };
    }

    await markWebhookEvent(env, webhookEventId, 'ignored', fetchImpl);
    return { ok: true, status: 'ignored' };
  } catch (err) {
    const safeMsg = scrubLogText(err instanceof Error ? err.message : String(err)).slice(0, 500);
    await markWebhookEvent(env, webhookEventId, 'failed', fetchImpl, safeMsg).catch(() => {});
    throw err;
  }
}
