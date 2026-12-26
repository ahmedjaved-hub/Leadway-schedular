import { NextResponse } from 'next/server';
import { requireOwnerSession } from '@/lib/auth/owner-guard';
import { createServerSupabaseClient } from '@/lib/supabase/server';
import { redactSensitive } from '@/lib/security/redaction';

export async function DELETE(
  _request: Request,
  context: { params: Promise<{ accountId: string }> },
) {
  try {
    const session = await requireOwnerSession();
    if (!session.ok) {
      return NextResponse.json({ error: session.error }, { status: session.status });
    }

    const { accountId } = await context.params;
    const supabase = await createServerSupabaseClient();
    const { error } = await supabase
      .from('social_accounts')
      .delete()
      .eq('id', accountId)
      .eq('user_id', session.user.id)
      .eq('platform', 'youtube');

    if (error) {
      if (error.code === '23503') {
        return NextResponse.json(
          {
            error:
              'Cannot disconnect channel while posts reference it. Delete or archive linked posts first.',
          },
          { status: 409 },
        );
      }
      console.error('[oauth/google/youtube] DELETE failed:', redactSensitive(error));
      return NextResponse.json({ error: 'Failed to disconnect YouTube channel' }, { status: 500 });
    }

    return NextResponse.json({ ok: true });
  } catch (err) {
    console.error('[oauth/google/youtube] DELETE error:', redactSensitive(err));
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}
