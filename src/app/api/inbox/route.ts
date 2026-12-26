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

    const [convRes, accountsRes, totalCountRes, unreadCountRes, unansweredCountRes] =
      await Promise.all([
        convQuery,
        supabase
          .from('social_accounts')
          .select('id, platform, account_name, username, connection_status')
          .eq('user_id', session.user.id)
          .in('platform', ['youtube', 'facebook', 'instagram'])
          .order('platform', { ascending: true })
          .order('account_name', { ascending: true }),
        supabase
          .from('conversations')
          .select('id', { count: 'exact', head: true })
          .eq('user_id', session.user.id),
        supabase
          .from('conversations')
          .select('id', { count: 'exact', head: true })
          .eq('user_id', session.user.id)
          .eq('read_status', false),
        supabase
          .from('conversations')
          .select('id', { count: 'exact', head: true })
          .eq('user_id', session.user.id)
          .eq('is_answered', false),
      ]);

    if (convRes.error) {
      console.error('[api/inbox] conversations query failed:', redactSensitive(convRes.error));
      return NextResponse.json({ error: 'Failed to load inbox conversations' }, { status: 500 });
    }
    if (accountsRes.error) {
      console.error('[api/inbox] social_accounts query failed:', redactSensitive(accountsRes.error));
      return NextResponse.json({ error: 'Failed to load connected accounts' }, { status: 500 });
    }
    if (totalCountRes.error || unreadCountRes.error || unansweredCountRes.error) {
      console.error(
        '[api/inbox] summary count query failed:',
        redactSensitive(totalCountRes.error || unreadCountRes.error || unansweredCountRes.error),
      );
      return NextResponse.json({ error: 'Failed to load inbox summary' }, { status: 500 });
    }

    const rawConvs = (convRes.data ?? []) as Array<ConversationRow & { social_accounts?: unknown }>;
    const convIds = rawConvs.map((c) => c.id);

    const latestByConv = new Map<string, InboxLatestMessage>();
    const allTextsByConv = new Map<string, string[]>();
    const matchedConvIds = new Set<string>();

    if (convIds.length > 0) {
      const escapedQ = q ? q.replace(/[\\%_]/g, '\\$&') : '';
      const [msgRes, searchMsgRes] = await Promise.all([
        supabase
          .from('messages')
          .select('id, conversation_id, message_text, sender_name, direction, message_timestamp')
          .eq('user_id', session.user.id)
          .in('conversation_id', convIds)
          .order('message_timestamp', { ascending: false })
          .limit(1000),
        q
          ? supabase
              .from('messages')
              .select('conversation_id')
              .eq('user_id', session.user.id)
              .in('conversation_id', convIds)
              .ilike('message_text', `%${escapedQ}%`)
              .limit(200)
          : Promise.resolve({ data: null, error: null }),
      ]);

      if (msgRes.error) {
        console.error('[api/inbox] messages batch query failed:', redactSensitive(msgRes.error));
        return NextResponse.json({ error: 'Failed to load conversation messages' }, { status: 500 });
      }
      if (searchMsgRes.error) {
        console.error('[api/inbox] messages search query failed:', redactSensitive(searchMsgRes.error));
        return NextResponse.json({ error: 'Failed to search conversation messages' }, { status: 500 });
      }

      for (const row of searchMsgRes.data ?? []) {
        if (typeof row.conversation_id === 'string') {
          matchedConvIds.add(row.conversation_id);
        }
      }

      for (const row of msgRes.data ?? []) {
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
        if (matchedConvIds.has(conv.id)) {
          return true;
        }
        if (matchesInboxSearch(conv, conv.latest_message?.message_text ?? null, q)) {
          return true;
        }
        const texts = allTextsByConv.get(conv.id) ?? [];
        return texts.some((text) => matchesInboxSearch(conv, text, q));
      });
    }

    const summary = {
      total: totalCountRes.count ?? 0,
      unread: unreadCountRes.count ?? 0,
      unanswered: unansweredCountRes.count ?? 0,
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
