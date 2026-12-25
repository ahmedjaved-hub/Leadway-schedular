import { NextResponse } from 'next/server';
import { createServerSupabaseClient } from '@/lib/supabase/server';

export async function POST() {
  try {
    const supabase = await createServerSupabaseClient();
    await supabase.auth.signOut();
    return NextResponse.json({ ok: true });
  } catch (err) {
    console.error('[auth/logout] signOut failed:', err instanceof Error ? err.message : 'unknown');
    return NextResponse.json({ error: 'Unable to sign out' }, { status: 500 });
  }
}
