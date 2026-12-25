import { NextResponse } from 'next/server';
import { requireOwnerSession } from '@/lib/auth/owner-guard';
import { createServerSupabaseClient } from '@/lib/supabase/server';
import {
  DEFAULT_USER_SETTINGS,
  mergeUserSettingsPatch,
  userSettingsPatchSchema,
  type UserSettingsValues,
} from '@/lib/settings/schema';
import { redactSensitive } from '@/lib/security/redaction';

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

    const { error: initError } = await supabase
      .from('user_settings')
      .upsert(
        {
          user_id: session.user.id,
          ...DEFAULT_USER_SETTINGS,
        },
        { onConflict: 'user_id', ignoreDuplicates: true },
      );

    if (initError) {
      console.error('[api/settings] default init failed:', redactSensitive(initError));
      return NextResponse.json({ error: 'Failed to initialize settings' }, { status: 500 });
    }

    const { data: initialized, error: reloadError } = await supabase
      .from('user_settings')
      .select('*')
      .eq('user_id', session.user.id)
      .single();

    if (reloadError) {
      console.error('[api/settings] reload failed:', redactSensitive(reloadError));
      return NextResponse.json({ error: 'Failed to load initialized settings' }, { status: 500 });
    }

    return NextResponse.json({ settings: initialized });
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

    let rawBody: unknown;
    try {
      rawBody = await request.json();
    } catch {
      return NextResponse.json({ error: 'Invalid JSON request body' }, { status: 400 });
    }

    const parsed = userSettingsPatchSchema.safeParse(rawBody);
    if (!parsed.success) {
      return NextResponse.json(
        { error: 'Validation failed', issues: parsed.error.issues },
        { status: 400 },
      );
    }

    const supabase = await createServerSupabaseClient();
    const { data: existing, error: readError } = await supabase
      .from('user_settings')
      .select('default_timezone, notification_preferences, automation_settings')
      .eq('user_id', session.user.id)
      .maybeSingle();

    if (readError) {
      console.error('[api/settings] PATCH read failed:', redactSensitive(readError));
      return NextResponse.json({ error: 'Failed to load existing settings' }, { status: 500 });
    }

    const merged = mergeUserSettingsPatch(
      existing as Partial<UserSettingsValues> | null,
      parsed.data,
    );

    const { data, error } = await supabase
      .from('user_settings')
      .upsert(
        {
          user_id: session.user.id,
          ...merged,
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
