import { NextResponse } from 'next/server';
import { requireOwnerSession } from '@/lib/auth/owner-guard';
import { getServerEnv } from '@/lib/env';
import { signN8nWebhook } from '@/lib/security/hmac';
import { redactSensitive } from '@/lib/security/redaction';
import { collectInsightsSchema } from '@/lib/insights/schema';

const COLLECT_TIMEOUT_MS = 55_000;

export async function POST(request: Request) {
  try {
    const session = await requireOwnerSession();
    if (!session.ok) {
      return NextResponse.json({ error: session.error }, { status: session.status });
    }

    let rawJson: unknown = {};
    const rawText = await request.text();
    if (rawText.trim().length > 0) {
      try {
        rawJson = JSON.parse(rawText);
      } catch {
        return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 });
      }
    }

    const parsed = collectInsightsSchema.safeParse(rawJson);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message || 'Validation failed' },
        { status: 400 },
      );
    }

    const env = getServerEnv();
    const payload = {
      userId: session.user.id,
      ...parsed.data,
    };
    const body = JSON.stringify(payload);
    const tsSec = Math.floor(Date.now() / 1000);
    const signature = signN8nWebhook(body, tsSec, env.N8N_WEBHOOK_SECRET);

    let res: Response;
    try {
      res = await fetch(`${env.N8N_WEBHOOK_BASE_URL}/webhook/leadway-collect-analytics`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-leadway-timestamp': String(tsSec),
          'x-leadway-signature': signature,
        },
        body,
        signal: AbortSignal.timeout(COLLECT_TIMEOUT_MS),
      });
    } catch (fetchErr) {
      console.error('[api/insights/collect] n8n webhook call failed:', redactSensitive(fetchErr));
      return NextResponse.json(
        { error: 'Unable to reach analytics collector workflow on n8n' },
        { status: 502 },
      );
    }

    const wfBody = (await res.json().catch(() => null)) as unknown;
    const wfRecord =
      wfBody && typeof wfBody === 'object' && !Array.isArray(wfBody)
        ? (wfBody as Record<string, unknown>)
        : null;
    if (!res.ok || wfRecord?.ok === false) {
      const rawError =
        (typeof wfRecord?.error === 'string' && wfRecord.error) ||
        (typeof wfRecord?.message === 'string' && wfRecord.message) ||
        `Analytics collector workflow failed with status ${res.status}`;
      return NextResponse.json({ error: redactSensitive(rawError) }, { status: 502 });
    }

    return NextResponse.json({
      ...(wfRecord ? redactSensitive(wfRecord) : {}),
      ok: true,
    });
  } catch (err) {
    console.error('[api/insights/collect] POST error:', redactSensitive(err));
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}
