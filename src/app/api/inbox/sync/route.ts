import { NextResponse } from 'next/server';
import { requireOwnerSession } from '@/lib/auth/owner-guard';
import { getServerEnv } from '@/lib/env';
import { signN8nWebhook } from '@/lib/security/hmac';
import { redactSensitive } from '@/lib/security/redaction';
import { syncInboxSchema } from '@/lib/inbox/schema';

const SYNC_TIMEOUT_MS = 50_000;

export async function POST(request: Request) {
  try {
    const session = await requireOwnerSession();
    if (!session.ok) {
      return NextResponse.json({ error: session.error }, { status: session.status });
    }

    let filters: { accountId?: string; platform?: 'youtube' | 'facebook' | 'instagram' } = {};
    const rawText = await request.text();
    if (rawText.trim().length > 0) {
      let rawJson: unknown;
      try {
        rawJson = JSON.parse(rawText);
      } catch {
        return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 });
      }
      const parsed = syncInboxSchema.safeParse(rawJson);
      if (!parsed.success) {
        return NextResponse.json(
          { error: parsed.error.issues[0]?.message || 'Validation failed' },
          { status: 400 },
        );
      }
      filters = parsed.data;
    }

    const env = getServerEnv();
    const payload = {
      userId: session.user.id,
      ...(filters.accountId ? { accountId: filters.accountId } : {}),
      ...(filters.platform ? { platform: filters.platform } : {}),
    };
    const body = JSON.stringify(payload);
    const tsSec = Math.floor(Date.now() / 1000);
    const signature = signN8nWebhook(body, tsSec, env.N8N_WEBHOOK_SECRET);

    let res: Response;
    try {
      res = await fetch(`${env.N8N_WEBHOOK_BASE_URL}/webhook/leadway-inbox-sync`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-leadway-timestamp': String(tsSec),
          'x-leadway-signature': signature,
        },
        body,
        signal: AbortSignal.timeout(SYNC_TIMEOUT_MS),
      });
    } catch (fetchErr) {
      console.error('[api/inbox/sync] n8n webhook call failed:', redactSensitive(fetchErr));
      return NextResponse.json(
        { error: 'Unable to reach inbox sync workflow on n8n' },
        { status: 502 },
      );
    }

    const wfBody = (await res.json().catch(() => null)) as Record<string, unknown> | null;
    if (!res.ok || wfBody?.ok === false) {
      const rawError =
        (typeof wfBody?.error === 'string' && wfBody.error) ||
        (typeof wfBody?.message === 'string' && wfBody.message) ||
        `Inbox sync workflow failed with status ${res.status}`;
      return NextResponse.json({ error: redactSensitive(rawError) }, { status: 502 });
    }

    return NextResponse.json({
      ...(wfBody && typeof wfBody === 'object' ? redactSensitive(wfBody) : {}),
      ok: true,
    });
  } catch (err) {
    console.error('[api/inbox/sync] POST error:', redactSensitive(err));
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}
