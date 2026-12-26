import { getServerEnv } from '@/lib/env';
import { signN8nWebhook } from '@/lib/security/hmac';
import { redactSensitive } from '@/lib/security/redaction';

const TRIGGER_TIMEOUT_MS = 5000;

export async function triggerN8nWebhook(
  path: string,
  payload: Record<string, unknown>,
  fetchImpl: typeof fetch = fetch,
): Promise<{ ok: boolean; status?: number; error?: string }> {
  try {
    const env = getServerEnv();
    const normalizedPath = path.startsWith('/') ? path : `/${path}`;
    const body = JSON.stringify(payload);
    const tsSec = Math.floor(Date.now() / 1000);
    const sig = signN8nWebhook(body, tsSec, env.N8N_WEBHOOK_SECRET);

    const res = await fetchImpl(`${env.N8N_WEBHOOK_BASE_URL}${normalizedPath}`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-leadway-timestamp': String(tsSec),
        'x-leadway-signature': sig,
      },
      body,
      signal: AbortSignal.timeout(TRIGGER_TIMEOUT_MS),
    });

    if (!res.ok) {
      return { ok: false, status: res.status, error: `n8n webhook returned ${res.status}` };
    }
    return { ok: true, status: res.status };
  } catch (err) {
    console.error('[n8n/trigger] webhook call failed:', redactSensitive(err));
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Unable to reach n8n webhook',
    };
  }
}
