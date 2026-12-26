import { NextResponse } from 'next/server';
import { requireOwnerSession } from '@/lib/auth/owner-guard';
import { createServerSupabaseClient } from '@/lib/supabase/server';
import { redactSensitive } from '@/lib/security/redaction';
import {
  conversationIdSchema,
  normalizeJoinedAccount,
  patchConversationSchema,
} from '@/lib/inbox/schema';

export async function GET(
  _request: Request,
  context: { params: Promise<{ id: string }> },
) {
  try {
    const session = await requireOwnerSession();
    if (!session.ok) {
      return NextResponse.json({ error: session.error }, { status: session.status });
    }

    const { id } = await context.params;
    const idCheck = conversationIdSchema.safeParse(id);
    if (!idCheck.success) {
      return NextResponse.json({ error: 'Invalid conversation ID' }, { status: 400 });
    }

    const supabase = await createServerSupabaseClient();
    const { data: conversation, error: convErr } = await supabase
      .from('conversations')
      .select('*, social_accounts(id, platform, account_name, username, connection_status)')
      .eq('id', id)
      .eq('user_id', session.user.id)
      .maybeSingle();

    if (convErr) {
      console.error('[api/inbox/[id]] GET conversation failed:', redactSensitive(convErr));
      return NextResponse.json({ error: 'Failed to load conversation' }, { status: 500 });
    }
    if (!conversation) {
      return NextResponse.json({ error: 'Conversation not found' }, { status: 404 });
    }

    const { data: messages, error: msgErr } = await supabase
      .from('messages')
      .select('*')
      .eq('conversation_id', id)
      .eq('user_id', session.user.id)
      .order('message_timestamp', { ascending: false })
      .limit(200);

    if (msgErr) {
      console.error('[api/inbox/[id]] GET messages failed:', redactSensitive(msgErr));
      return NextResponse.json({ error: 'Failed to load conversation messages' }, { status: 500 });
    }

    const chronologicalMessages = [...(messages ?? [])].reverse();

    return NextResponse.json({
      conversation: redactSensitive({
        ...conversation,
        social_accounts: normalizeJoinedAccount(conversation.social_accounts),
      }),
      messages: redactSensitive(chronologicalMessages),
    });
  } catch (err) {
    console.error('[api/inbox/[id]] GET error:', redactSensitive(err));
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}

export async function PATCH(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  try {
    const session = await requireOwnerSession();
    if (!session.ok) {
      return NextResponse.json({ error: session.error }, { status: session.status });
    }

    const { id } = await context.params;
    const idCheck = conversationIdSchema.safeParse(id);
    if (!idCheck.success) {
      return NextResponse.json({ error: 'Invalid conversation ID' }, { status: 400 });
    }

    let raw: unknown;
    try {
      raw = await request.json();
    } catch {
      return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 });
    }

    const parsed = patchConversationSchema.safeParse(raw);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message || 'Validation failed' },
        { status: 400 },
      );
    }

    const supabase = await createServerSupabaseClient();
    const { data: updated, error: updErr } = await supabase
      .from('conversations')
      .update({ read_status: parsed.data.read_status })
      .eq('id', id)
      .eq('user_id', session.user.id)
      .select('*, social_accounts(id, platform, account_name, username, connection_status)')
      .maybeSingle();

    if (updErr) {
      console.error('[api/inbox/[id]] PATCH failed:', redactSensitive(updErr));
      return NextResponse.json({ error: 'Failed to update conversation' }, { status: 500 });
    }
    if (!updated) {
      return NextResponse.json({ error: 'Conversation not found' }, { status: 404 });
    }

    return NextResponse.json({
      conversation: redactSensitive({
        ...updated,
        social_accounts: normalizeJoinedAccount(updated.social_accounts),
      }),
    });
  } catch (err) {
    console.error('[api/inbox/[id]] PATCH error:', redactSensitive(err));
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}
