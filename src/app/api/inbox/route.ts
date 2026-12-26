import { NextResponse } from 'next/server';
import { requireOwnerSession } from '@/lib/auth/owner-guard';
import { createServerSupabaseClient } from '@/lib/supabase/server';
import { redactSensitive } from '@/lib/security/redaction';
import {
  inboxQuerySchema,
  matchesInboxSearch,
  normalizeJoinedAccount,
  type InboxConversationItem,
  type InboxLatestMessage,
} from '@/lib/inbox/schema';
import type { ConversationRow } from '@/lib/db/types';

export async function GET(request: Request) {
  try {
    const session = await requireOwnerSession();
    if (!session.ok) {
      return NextResponse.json({ error: session.error }, { status: session.status });
    }

    const url = new URL(request.url);
    const parsed = inboxQuerySchema.safeParse({
      platform: url.searchParams.get('platform') || undefined,
      accountId: url.searchParams.get('accountId') || undefined,
      readStatus: url.searchParams.get('readStatus') || undefined,
      unansweredOnly: url.searchParams.get('unansweredOnly') || undefined,
      q: url.searchParams.get('q') ?? undefined,
    });

    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message || 'Invalid query parameters' },
        { status: 400 },
      );
    }

    const { platform, accountId, readStatus, unansweredOnly, q } = parsed.data;
    const supabase = await createServerSupabaseClient();

    let convQuery = supabase
      .from('conversations')
      .select('*, social_accounts(id, platform, account_name, username, connection_status)')
      .eq('user_id', session.user.id)
      .order('last_message_at', { ascending: false, nullsFirst: false })
      .order('created_at', { ascending: false })
      .limit(150);

    if (platform !== 'all') {
      convQuery = convQuery.eq('platform', platform);
    }
    if (accountId) {
      convQuery = convQuery.eq('social_account_id', accountId);
    }
    if (readStatus === 'unread') {
      convQuery = convQuery.eq('read_status', false);
    } else if (readStatus === 'read') {
      convQuery = convQuery.eq('read_status', true);
    }
    if (unansweredOnly) {
      convQuery = convQuery.eq('is_answered', false);
    }

    const [convRes, accountsRes] = await Promise.all([
      convQuery,
      supabase
        .from('social_accounts')
        .select('id, platform, account_name, username, connection_status')
        .eq('user_id', session.user.id)
        .in('platform', ['youtube', 'facebook', 'instagram'])
        .order('platform', { ascending: true })
        .order('account_name', { ascending: true }),
    ]);

    if (convRes.error) {
      console.error('[api/inbox] conversations query failed:', redactSensitive(convRes.error));
      return NextResponse.json({ error: 'Failed to load inbox conversations' }, { status: 500 });
    }
    if (accountsRes.error) {
      console.error('[api/inbox] social_accounts query failed:', redactSensitive(accountsRes.error));
      return NextResponse.json({ error: 'Failed to load connected accounts' }, { status: 500 });
    }

    const rawConvs = (convRes.data ?? []) as Array<ConversationRow & { social_accounts?: unknown }>;
    const convIds = rawConvs.map((c) => c.id);

    const latestByConv = new Map<string, InboxLatestMessage>();
    const allTextsByConv = new Map<string, string[]>();

    if (convIds.length > 0) {
      const { data: msgRows, error: msgErr } = await supabase
        .from('messages')
        .select('id, conversation_id, message_text, sender_name, direction, message_timestamp')
        .eq('user_id', session.user.id)
        .in('conversation_id', convIds)
        .order('message_timestamp', { ascending: false });

      if (msgErr) {
        console.error('[api/inbox] messages batch query failed:', redactSensitive(msgErr));
        return NextResponse.json({ error: 'Failed to load conversation messages' }, { status: 500 });
      }

      for (const row of msgRows ?? []) {
        const cid = row.conversation_id as string;
        if (!latestByConv.has(cid)) {
          latestByConv.set(cid, {
            id: row.id as string,
            message_text: (row.message_text as string | null) ?? null,
            sender_name: (row.sender_name as string | null) ?? null,
            direction: row.direction,
            message_timestamp: row.message_timestamp as string,
          });
        }
        if (typeof row.message_text === 'string' && row.message_text.length > 0) {
          const list = allTextsByConv.get(cid);
          if (list) {
            list.push(row.message_text);
          } else {
            allTextsByConv.set(cid, [row.message_text]);
          }
        }
      }
    }

    let conversations: InboxConversationItem[] = rawConvs.map((row) => ({
      ...row,
      social_accounts: normalizeJoinedAccount(row.social_accounts),
      latest_message: latestByConv.get(row.id) ?? null,
    }));

    if (q) {
      conversations = conversations.filter((conv) => {
        if (matchesInboxSearch(conv, conv.latest_message?.message_text ?? null, q)) {
          return true;
        }
        const texts = allTextsByConv.get(conv.id) ?? [];
        return texts.some((text) => matchesInboxSearch(conv, text, q));
      });
    }

    const summary = {
      total: conversations.length,
      unread: conversations.filter((c) => !c.read_status).length,
      unanswered: conversations.filter((c) => !c.is_answered).length,
    };

    return NextResponse.json({
      conversations: redactSensitive(conversations),
      accounts: redactSensitive(accountsRes.data ?? []),
      summary,
    });
  } catch (err) {
    console.error('[api/inbox] GET error:', redactSensitive(err));
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}
