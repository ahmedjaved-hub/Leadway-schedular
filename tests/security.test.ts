import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { encryptToken, decryptToken } from '@/lib/security/crypto';
import {
  signN8nWebhook,
  verifyN8nWebhook,
  mintMediaProxyToken,
  verifyMediaProxyToken,
} from '@/lib/security/hmac';
import {
  verifyMetaWebhookSignature,
  parseMetaSignedRequest,
} from '@/lib/security/meta-signature';
import { redactSensitive } from '@/lib/security/redaction';

const KEY_A = '0123456789abcdef'.repeat(4);
const KEY_B = 'fedcba9876543210'.repeat(4);

describe('AES-256-GCM token crypto', () => {
  it('round-trips plaintext with unique random IV per call', () => {
    const c1 = encryptToken('ya29.secret-oauth-token', KEY_A);
    const c2 = encryptToken('ya29.secret-oauth-token', KEY_A);
    expect(c1).toMatch(/^v1:/);
    expect(c1).not.toBe(c2);
    expect(decryptToken(c1, KEY_A)).toBe('ya29.secret-oauth-token');
  });

  it('rejects wrong key or tampered ciphertext/tag', () => {
    const enc = encryptToken('refresh-token', KEY_A);
    expect(() => decryptToken(enc, KEY_B)).toThrow();
    const parts = enc.split(':');
    parts[3] = Buffer.from('tampered').toString('base64');
    expect(() => decryptToken(parts.join(':'), KEY_A)).toThrow();
  });
});

describe('HMAC n8n webhooks & media proxy tokens', () => {
  it('verifies fresh n8n webhook and rejects replayed (>300s) or mutated body', () => {
    const secret = 'webhook-secret-value-1234567890';
    const ts = 1_766_700_000;
    const body = JSON.stringify({ ping: true });
    const sig = signN8nWebhook(body, ts, secret);

    expect(
      verifyN8nWebhook({ body, timestampHeader: String(ts), signatureHeader: sig, secret, nowMs: (ts + 120) * 1000 }),
    ).toBe(true);
    expect(
      verifyN8nWebhook({ body, timestampHeader: String(ts), signatureHeader: sig, secret, nowMs: (ts + 301) * 1000 }),
    ).toBe(false);
    expect(
      verifyN8nWebhook({ body: body + ' ', timestampHeader: String(ts), signatureHeader: sig, secret, nowMs: ts * 1000 }),
    ).toBe(false);
  });

  it('rejects future-dated (>300s ahead) and bad-signature n8n webhooks', () => {
    const secret = 'webhook-secret-value-1234567890';
    const ts = 1_766_700_000;
    const body = JSON.stringify({ ping: true });
    const sig = signN8nWebhook(body, ts, secret);

    expect(
      verifyN8nWebhook({ body, timestampHeader: String(ts), signatureHeader: sig, secret, nowMs: (ts - 301) * 1000 }),
    ).toBe(false);
    expect(
      verifyN8nWebhook({ body, timestampHeader: String(ts), signatureHeader: '0'.repeat(64), secret, nowMs: ts * 1000 }),
    ).toBe(false);
  });

  it('rejects media proxy token replayed for a different fileId, tampered signature, or after expiry', () => {
    const secret = 'media-proxy-secret-value-123456';
    const now = 1_766_700_000;
    const token = mintMediaProxyToken({ fileId: 'drive-file-A', purpose: 'preview', exp: now + 300 }, secret);
    const [payloadPart] = token.split('.');

    expect(verifyMediaProxyToken(token, 'drive-file-A', secret, now + 60).ok).toBe(true);
    expect(verifyMediaProxyToken(`${payloadPart}.tampered-sig`, 'drive-file-A', secret, now + 60).ok).toBe(false);
    expect(verifyMediaProxyToken(token, 'drive-file-B', secret, now + 60).ok).toBe(false);
    expect(verifyMediaProxyToken(token, 'drive-file-A', secret, now + 301).ok).toBe(false);
  });
});

describe('Meta webhook & signed_request verification', () => {
  it('verifies X-Hub-Signature-256 and rejects tampered body', () => {
    const secret = 'meta-app-secret';
    const raw = '{"object":"page","entry":[]}';
    const sig = 'sha256=' + createHmac('sha256', secret).update(raw).digest('hex');
    expect(verifyMetaWebhookSignature(raw, sig, secret)).toBe(true);
    expect(verifyMetaWebhookSignature(raw + 'x', sig, secret)).toBe(false);
  });

  it('verifies Meta signed_request and rejects tampered signature', () => {
    const secret = 'meta-app-secret';
    const encodedPayload = Buffer.from(JSON.stringify({ user_id: '12345', algorithm: 'HMAC-SHA256' })).toString('base64url');
    const encodedSig = createHmac('sha256', secret).update(encodedPayload).digest('base64url');
    const valid = `${encodedSig}.${encodedPayload}`;

    const res = parseMetaSignedRequest(valid, secret);
    expect(res.ok).toBe(true);
    if (res.ok) expect(res.payload.user_id).toBe('12345');
    expect(parseMetaSignedRequest(`tampered.${encodedPayload}`, secret).ok).toBe(false);
  });
});

describe('sensitive log redaction', () => {
  it('recursively redacts tokens, secrets, passwords, api-key headers, and Error.message credentials', () => {
    const input = {
      status: 401,
      headers: {
        Authorization: 'Bearer secret-jwt',
        'x-api-key': 'raw-key-123',
        'content-type': 'application/json',
      },
      nested: [{ access_token: 'abc', refresh_token: 'def', safe: 'ok' }],
      err: new Error('Request failed: Bearer eyJhbGciOi.secret https://api.example.com?access_token=leak123&ok=1'),
      SUPABASE_SERVICE_ROLE_KEY: 'sbp_secret',
    };
    const out = redactSensitive(input) as unknown as {
      status: number;
      headers: Record<string, string>;
      nested: Array<Record<string, string>>;
      err: { message: string };
      SUPABASE_SERVICE_ROLE_KEY: string;
    };
    expect(out.status).toBe(401);
    expect(out.headers.Authorization).toBe('[REDACTED]');
    expect(out.headers['x-api-key']).toBe('[REDACTED]');
    expect(out.headers['content-type']).toBe('application/json');
    expect(out.nested[0].access_token).toBe('[REDACTED]');
    expect(out.nested[0].refresh_token).toBe('[REDACTED]');
    expect(out.nested[0].safe).toBe('ok');
    expect(out.err.message).not.toContain('eyJhbGciOi');
    expect(out.err.message).not.toContain('leak123');
    expect(out.err.message).toContain('[REDACTED]');
    expect(out.SUPABASE_SERVICE_ROLE_KEY).toBe('[REDACTED]');

    const metaLeak = redactSensitive(
      'Failed https://graph.facebook.com/v25.0/oauth/access_token?client_secret=supersec&fb_exchange_token=tok99&code=abc123 token EAAJ1234567890abcdefghij1234',
    );
    expect(metaLeak).not.toContain('supersec');
    expect(metaLeak).not.toContain('tok99');
    expect(metaLeak).not.toContain('abc123');
    expect(metaLeak).not.toContain('EAAJ1234567890');
  });
});
