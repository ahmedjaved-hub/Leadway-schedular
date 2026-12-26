import { NextResponse } from 'next/server';
import { requireOwnerSession } from '@/lib/auth/owner-guard';
import { createServerSupabaseClient } from '@/lib/supabase/server';
import { redactSensitive } from '@/lib/security/redaction';
import { buildInsightsCsv, insightsQuerySchema } from '@/lib/insights/schema';
import { loadInsightsForUser } from '@/lib/insights/query';

export async function GET(request: Request) {
  try {
    const session = await requireOwnerSession();
    if (!session.ok) {
      return NextResponse.json({ error: session.error }, { status: session.status });
    }

    const url = new URL(request.url);
    const parsed = insightsQuerySchema.safeParse({
      range: url.searchParams.get('range') || undefined,
      from: url.searchParams.get('from') || undefined,
      to: url.searchParams.get('to') || undefined,
      platform: url.searchParams.get('platform') || undefined,
      accountId: url.searchParams.get('accountId') || undefined,
    });

    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message || 'Invalid query parameters' },
        { status: 400 },
      );
    }

    const supabase = await createServerSupabaseClient();
    const result = await loadInsightsForUser({
      supabase,
      userId: session.user.id,
      query: parsed.data,
      logPrefix: '[api/insights/export]',
    });

    if (!result.ok) {
      return NextResponse.json({ error: result.error }, { status: result.status });
    }

    const csv = buildInsightsCsv(redactSensitive(result.payload));

    return new Response(csv, {
      status: 200,
      headers: {
        'content-type': 'text/csv; charset=utf-8',
        'content-disposition': `attachment; filename="leadway-insights-${parsed.data.range}.csv"`,
        'cache-control': 'no-store',
        'x-content-type-options': 'nosniff',
      },
    });
  } catch (err) {
    console.error('[api/insights/export] GET error:', redactSensitive(err));
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}
