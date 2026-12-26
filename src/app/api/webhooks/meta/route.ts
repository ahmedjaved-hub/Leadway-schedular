import { after, NextResponse } from 'next/server';
import { getServerEnv } from '@/lib/env';
import { extractMetaWebhookEvents, verifyMetaWebhookChallenge } from '@/lib/meta/webhook';
import { triggerN8nWebhook } from '@/lib/n8n/trigger';
import { verifyMetaWebhookSignature } from '@/lib/security/meta-signature';
import { redactSensitive } from '@/lib/security/redaction';
import { createAdminSupabaseClient } from '@/lib/supabase/admin';

const MAX_WEBHOOK_BODY_BYTES = 1024 * 1024;

function scheduleAfter(task: () => Promise<void>): void {
  try {
    after(task);
  } catch (err) {
    const msg = err instanceof Error ? err.message : '';
    if (/outside a request scope/i.test(msg)) {
      void task();
      return;
    }
    throw err;
  }
}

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
      headers: {
        'content-type': 'text/plain; charset=utf-8',
        'x-content-type-options': 'nosniff',
      },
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
    if (rawBody.length > MAX_WEBHOOK_BODY_BYTES) {
      return NextResponse.json({ error: 'Payload too large' }, { status: 413 });
    }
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

    const uniqueEvents = new Map<string, (typeof events)[number]>();
    for (const ev of events) {
      const key = `${ev.platform}:${ev.externalEventId}`;
      if (!uniqueEvents.has(key)) {
        uniqueEvents.set(key, ev);
      }
    }

    const rows = Array.from(uniqueEvents.values()).map((ev) => ({
      platform: ev.platform,
      event_type: ev.eventType,
      external_event_id: ev.externalEventId,
      payload_summary: ev.payloadSummary,
      processing_status: 'received',
    }));

    const admin = createAdminSupabaseClient();
    const { data: insertedRows, error: upsertErr } = await admin
      .from('webhook_events')
      .upsert(rows, { onConflict: 'platform,external_event_id', ignoreDuplicates: true })
      .select('id, platform, external_event_id');

    if (upsertErr) {
      console.error('[webhooks/meta] webhook_events upsert failed:', redactSensitive(upsertErr));
      return NextResponse.json({ ok: true, received: events.length, accepted: 0 });
    }

    const inserted = insertedRows ?? [];
    const toForward = inserted
      .map((row) => {
        const ev = uniqueEvents.get(`${row.platform}:${row.external_event_id}`);
        return row.id && ev ? { id: row.id, ev } : null;
      })
      .filter((item): item is { id: string; ev: (typeof events)[number] } => item !== null);

    if (toForward.length > 0) {
      scheduleAfter(async () => {
        await Promise.allSettled(
          toForward.map(async ({ id, ev }) => {
            let forwardError: unknown = null;
            try {
              const res = await triggerN8nWebhook('/webhook/leadway-inbox-webhook', {
                webhookEventId: id,
                platform: ev.platform,
                eventType: ev.eventType,
                event: ev.rawEvent,
              });
              if (!res.ok) {
                forwardError = res.error ?? 'n8n webhook forward failed';
              }
            } catch (err) {
              forwardError = err instanceof Error ? err.message : err;
            }

            if (forwardError !== null) {
              const { error: updateErr } = await admin
                .from('webhook_events')
                .update({
                  processing_status: 'failed',
                  error_message: String(redactSensitive(forwardError)).slice(0, 500),
                  processed_at: new Date().toISOString(),
                })
                .eq('id', id);

              if (updateErr) {
                console.error(
                  '[webhooks/meta] webhook_events failure status update failed:',
                  redactSensitive(updateErr),
                );
              }
            }
          }),
        );
      });
    }

    return NextResponse.json({
      ok: true,
      received: events.length,
      accepted: inserted.length,
    });
  } catch (err) {
    console.error('[webhooks/meta] POST error:', redactSensitive(err));
    return NextResponse.json({ error: 'Unable to process webhook event' }, { status: 500 });
  }
}
