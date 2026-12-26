import { NextResponse } from 'next/server';
import { requireOwnerSession } from '@/lib/auth/owner-guard';
import { createAdminSupabaseClient } from '@/lib/supabase/admin';
import { createServerSupabaseClient } from '@/lib/supabase/server';
import { redactSensitive } from '@/lib/security/redaction';

export async function GET(request: Request) {
  try {
    const session = await requireOwnerSession();
    if (!session.ok) {
      return NextResponse.json({ error: session.error }, { status: session.status });
    }

    const url = new URL(request.url);
    const status = url.searchParams.get('status');
    const workflow = url.searchParams.get('workflow');

    const supabase = await createServerSupabaseClient();
    let logsQuery = supabase
      .from('publishing_logs')
      .select('*')
      .eq('user_id', session.user.id)
      .order('created_at', { ascending: false })
      .limit(100);

    if (status && status !== 'all') {
      logsQuery = logsQuery.eq('status', status);
    }
    if (workflow && workflow !== 'all') {
      logsQuery = logsQuery.eq('workflow_name', workflow);
    }

    // webhook_events has service-role-only RLS (single-owner guard verified above).
    const admin = createAdminSupabaseClient();
    const [logsRes, webhooksRes] = await Promise.all([
      logsQuery,
      admin
        .from('webhook_events')
        .select('*')
        .order('received_at', { ascending: false })
        .limit(100),
    ]);

    if (logsRes.error) {
      console.error('[api/logs] publishing_logs query failed:', redactSensitive(logsRes.error));
      return NextResponse.json({ error: 'Failed to load automation logs' }, { status: 500 });
    }

    return NextResponse.json({
      publishingLogs: redactSensitive(logsRes.data ?? []),
      webhookEvents: redactSensitive(webhooksRes.data ?? []),
    });
  } catch (err) {
    console.error('[api/logs] GET error:', redactSensitive(err));
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}
