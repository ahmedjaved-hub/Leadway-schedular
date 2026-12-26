import { NextResponse } from 'next/server';
import { requireOwnerSession } from '@/lib/auth/owner-guard';
import { createServerSupabaseClient } from '@/lib/supabase/server';
import { getServerEnv } from '@/lib/env';
import { signN8nWebhook } from '@/lib/security/hmac';
import { redactSensitive } from '@/lib/security/redaction';
import { conversationIdSchema, replyConversationSchema } from '@/lib/inbox/schema';

const REPLY_TIMEOUT_MS = 30_000;

export async function POST(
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

    const parsed = replyConversationSchema.safeParse(raw);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message || 'Validation failed' },
        { status: 400 },
      );
    }

    const supabase = await createServerSupabaseClient();
    const { data: conversation, error: convErr } = await supabase
      .from('conversations')
      .select('id, can_reply, limitation_note')
      .eq('id', id)
      .eq('user_id', session.user.id)
      .maybeSingle();

    if (convErr) {
      console.error('[api/inbox/[id]/reply] conversation lookup failed:', redactSensitive(convErr));
      return NextResponse.json({ error: 'Failed to load conversation' }, { status: 500 });
    }
    if (!conversation) {
      return NextResponse.json({ error: 'Conversation not found' }, { status: 404 });
    }

    if (!conversation.can_reply) {
      return NextResponse.json(
        {
          error:
            conversation.limitation_note ||
            'Replies are not supported on this conversation.',
        },
        { status: 400 },
      );
    }

    const env = getServerEnv();
    const payload = {
      conversationId: conversation.id,
      userId: session.user.id,
      messageText: parsed.data.messageText,
    };
    const body = JSON.stringify(payload);
    const tsSec = Math.floor(Date.now() / 1000);
    const signature = signN8nWebhook(body, tsSec, env.N8N_WEBHOOK_SECRET);

    let res: Response;
    try {
      res = await fetch(`${env.N8N_WEBHOOK_BASE_URL}/webhook/leadway-inbox-reply`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-leadway-timestamp': String(tsSec),
          'x-leadway-signature': signature,
        },
        body,
        signal: AbortSignal.timeout(REPLY_TIMEOUT_MS),
      });
    } catch (fetchErr) {
      console.error('[api/inbox/[id]/reply] n8n webhook call failed:', redactSensitive(fetchErr));
      return NextResponse.json(
        { error: 'Unable to reach inbox reply automation workflow' },
        { status: 502 },
      );
    }

    const wfBody = (await res.json().catch(() => null)) as Record<string, unknown> | null;
    if (!res.ok || wfBody?.ok === false) {
      const rawError =
        (typeof wfBody?.error === 'string' && wfBody.error) ||
        (typeof wfBody?.message === 'string' && wfBody.message) ||
        `Reply workflow failed with status ${res.status}`;
      const cleanError = redactSensitive(rawError);
      const status = res.status >= 400 && res.status < 500 ? 400 : 502;
      return NextResponse.json({ error: cleanError }, { status });
    }

    let savedMessage: unknown =
      wfBody && typeof wfBody.message === 'object' && wfBody.message !== null
        ? wfBody.message
        : null;

    if (!savedMessage) {
      const { data: latestOutbound } = await supabase
        .from('messages')
        .select('*')
        .eq('conversation_id', conversation.id)
        .eq('user_id', session.user.id)
        .eq('direction', 'outbound')
        .order('message_timestamp', { ascending: false })
        .limit(1)
        .maybeSingle();
      savedMessage = latestOutbound ?? null;
    }

    return NextResponse.json(
      { ok: true, message: redactSensitive(savedMessage) },
      { status: 201 },
    );
  } catch (err) {
    console.error('[api/inbox/[id]/reply] POST error:', redactSensitive(err));
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}
