import { NextResponse } from 'next/server';
import { getServerEnv } from '@/lib/env';
import { extractMetaWebhookEvents, verifyMetaWebhookChallenge } from '@/lib/meta/webhook';
import { triggerN8nWebhook } from '@/lib/n8n/trigger';
import { verifyMetaWebhookSignature } from '@/lib/security/meta-signature';
import { redactSensitive } from '@/lib/security/redaction';
import { createAdminSupabaseClient } from '@/lib/supabase/admin';

export async function GET(request: Request) {
  try {
    const env = getServerEnv();
    const { searchParams } = new URL(request.url);
    const result = verifyMetaWebhookChallenge({
      mode: searchParams.get('hub.mode'),
      verifyToken: searchParams.get('hub.verify_token'),
      challenge: searchParams.get('hub.challenge'),
      expectedVerifyToken: env.META_WEBHOOK_VERIFY_TOKEN,
    });

    if (!result.ok) {
      return NextResponse.json({ error: result.error }, { status: result.status });
    }

    return new Response(result.challenge, {
      status: 200,
      headers: { 'content-type': 'text/plain; charset=utf-8' },
    });
  } catch (err) {
    console.error('[webhooks/meta] GET error:', redactSensitive(err));
    return NextResponse.json({ error: 'Unable to verify webhook challenge' }, { status: 500 });
  }
}

export async function POST(request: Request) {
  try {
    const env = getServerEnv();
    const rawBody = await request.text();
    const sig = request.headers.get('x-hub-signature-256');

    if (
      !env.META_APP_SECRET.trim() ||
      !verifyMetaWebhookSignature(rawBody, sig, env.META_APP_SECRET)
    ) {
      return NextResponse.json({ error: 'Invalid webhook signature' }, { status: 401 });
    }

    let payload: unknown;
    try {
      payload = JSON.parse(rawBody);
    } catch {
      return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 });
    }

    const events = extractMetaWebhookEvents(payload);
    if (events.length === 0) {
      return NextResponse.json({ ok: true, received: 0, accepted: 0 });
    }

    const admin = createAdminSupabaseClient();
    const forwards: Array<Promise<unknown>> = [];
    let newlyInsertedCount = 0;

    for (const ev of events) {
      const { data: insertedRows, error: upsertErr } = await admin
        .from('webhook_events')
        .upsert(
          {
            platform: ev.platform,
            event_type: ev.eventType,
            external_event_id: ev.externalEventId,
            payload_summary: ev.payloadSummary,
            processing_status: 'received',
          },
          { onConflict: 'platform,external_event_id', ignoreDuplicates: true },
        )
        .select('id');

      if (upsertErr) {
        console.error('[webhooks/meta] webhook_events upsert failed:', redactSensitive(upsertErr));
        continue;
      }

      const inserted = insertedRows?.[0];
      if (inserted?.id) {
        newlyInsertedCount += 1;
        forwards.push(
          triggerN8nWebhook('/webhook/leadway-inbox-webhook', {
            webhookEventId: inserted.id,
            platform: ev.platform,
            eventType: ev.eventType,
            event: ev.rawEvent,
          }),
        );
      }
    }

    if (forwards.length > 0) {
      await Promise.allSettled(forwards);
    }

    return NextResponse.json({
      ok: true,
      received: events.length,
      accepted: newlyInsertedCount,
    });
  } catch (err) {
    console.error('[webhooks/meta] POST error:', redactSensitive(err));
    return NextResponse.json({ error: 'Unable to process webhook event' }, { status: 500 });
  }
}
