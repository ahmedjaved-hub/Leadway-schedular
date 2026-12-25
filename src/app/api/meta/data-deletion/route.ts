import { NextResponse } from 'next/server';
import { getServerEnv } from '@/lib/env';
import { createAdminSupabaseClient } from '@/lib/supabase/admin';
import { handleMetaDataDeletion } from '@/lib/meta/data-deletion';
import { redactSensitive } from '@/lib/security/redaction';

export async function POST(request: Request) {
  try {
    const env = getServerEnv();
    let signedRequest: string | null = null;

    const contentType = request.headers.get('content-type') ?? '';
    if (contentType.includes('application/x-www-form-urlencoded')) {
      const text = await request.text();
      signedRequest = new URLSearchParams(text).get('signed_request');
    } else if (contentType.includes('multipart/form-data')) {
      const formData = await request.formData();
      const raw = formData.get('signed_request');
      signedRequest = typeof raw === 'string' ? raw : null;
    } else if (contentType.includes('application/json')) {
      try {
        const json = (await request.json()) as { signed_request?: unknown };
        signedRequest = typeof json.signed_request === 'string' ? json.signed_request : null;
      } catch {
        return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 });
      }
    }

    const result = handleMetaDataDeletion(
      signedRequest,
      env.META_APP_SECRET,
      env.NEXT_PUBLIC_APP_URL,
    );

    if (result.status !== 200) {
      console.error('[meta/data-deletion] rejected callback:', redactSensitive(result.body));
    } else if (typeof result.body.confirmation_code === 'string') {
      try {
        const admin = createAdminSupabaseClient();
        await admin.from('webhook_events').upsert(
          {
            platform: 'facebook',
            event_type: 'data_deletion',
            external_event_id: result.body.confirmation_code,
            payload_summary: { confirmation_code: result.body.confirmation_code },
            processing_status: 'received',
          },
          { onConflict: 'platform,external_event_id', ignoreDuplicates: true },
        );
      } catch (dbErr) {
        console.error('[meta/data-deletion] receipt log failed:', redactSensitive(dbErr));
      }
    }

    return NextResponse.json(result.body, { status: result.status });
  } catch (err) {
    console.error(
      '[meta/data-deletion] unexpected error:',
      redactSensitive(err instanceof Error ? { message: err.message } : { error: 'unknown' }),
    );
    return NextResponse.json({ error: 'Unable to process data deletion callback' }, { status: 500 });
  }
}
