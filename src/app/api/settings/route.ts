import { NextResponse } from 'next/server';
import { requireOwnerSession } from '@/lib/auth/owner-guard';
import { createServerSupabaseClient } from '@/lib/supabase/server';
import { userSettingsPatchSchema } from '@/lib/settings/schema';
import { redactSensitive } from '@/lib/security/redaction';

const DEFAULT_SETTINGS = {
  default_timezone: 'Asia/Karachi',
  notification_preferences: {
    in_app: true,
    email: '',
    telegram_webhook_url: '',
  },
  automation_settings: {
    analytics_interval_hours: 6,
    max_publish_attempts: 5,
  },
};

export async function GET() {
  try {
    const session = await requireOwnerSession();
    if (!session.ok) {
      return NextResponse.json({ error: session.error }, { status: session.status });
    }

    const supabase = await createServerSupabaseClient();
    const { data, error } = await supabase
      .from('user_settings')
      .select('*')
      .eq('user_id', session.user.id)
      .maybeSingle();

    if (error) {
      console.error('[api/settings] GET failed:', redactSensitive(error));
      return NextResponse.json({ error: 'Failed to load settings' }, { status: 500 });
    }

    if (data) {
      return NextResponse.json({ settings: data });
    }

    const { data: created, error: insertError } = await supabase
      .from('user_settings')
      .upsert(
        {
          user_id: session.user.id,
          ...DEFAULT_SETTINGS,
        },
        { onConflict: 'user_id' },
      )
      .select('*')
      .single();

    if (insertError) {
      console.error('[api/settings] default upsert failed:', redactSensitive(insertError));
      return NextResponse.json({ error: 'Failed to initialize settings' }, { status: 500 });
    }

    return NextResponse.json({ settings: created });
  } catch (err) {
    console.error('[api/settings] GET error:', redactSensitive(err));
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}

export async function PATCH(request: Request) {
  try {
    const session = await requireOwnerSession();
    if (!session.ok) {
      return NextResponse.json({ error: session.error }, { status: session.status });
    }

    const rawBody = await request.json();
    const parsed = userSettingsPatchSchema.safeParse(rawBody);
    if (!parsed.success) {
      return NextResponse.json(
        { error: 'Validation failed', issues: parsed.error.issues },
        { status: 400 },
      );
    }

    const supabase = await createServerSupabaseClient();
    const { data, error } = await supabase
      .from('user_settings')
      .upsert(
        {
          user_id: session.user.id,
          ...DEFAULT_SETTINGS,
          ...parsed.data,
        },
        { onConflict: 'user_id' },
      )
      .select('*')
      .single();

    if (error) {
      console.error('[api/settings] PATCH failed:', redactSensitive(error));
      return NextResponse.json({ error: 'Failed to save settings' }, { status: 500 });
    }

    return NextResponse.json({ settings: data });
  } catch (err) {
    console.error('[api/settings] PATCH error:', redactSensitive(err));
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}
