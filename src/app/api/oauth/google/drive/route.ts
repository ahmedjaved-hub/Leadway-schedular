import { NextResponse } from 'next/server';
import { requireOwnerSession } from '@/lib/auth/owner-guard';
import { createServerSupabaseClient } from '@/lib/supabase/server';
import { redactSensitive } from '@/lib/security/redaction';

export async function DELETE() {
  try {
    const session = await requireOwnerSession();
    if (!session.ok) {
      return NextResponse.json({ error: session.error }, { status: session.status });
    }

    const supabase = await createServerSupabaseClient();
    const { error } = await supabase
      .from('social_accounts')
      .delete()
      .eq('user_id', session.user.id)
      .eq('platform', 'google_drive');

    if (error) {
      console.error('[oauth/google/drive] DELETE failed:', redactSensitive(error));
      return NextResponse.json({ error: 'Failed to disconnect Google Drive' }, { status: 500 });
    }

    return NextResponse.json({ ok: true });
  } catch (err) {
    console.error('[oauth/google/drive] DELETE error:', redactSensitive(err));
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}
