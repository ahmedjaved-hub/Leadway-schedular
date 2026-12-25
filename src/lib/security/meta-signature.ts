import { createHmac, timingSafeEqual } from 'node:crypto';

function constantTimeEquals(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}

export function verifyMetaWebhookSignature(
  rawBody: string,
  signatureHeader: string | null,
  appSecret: string,
): boolean {
  if (!signatureHeader || !appSecret || !signatureHeader.startsWith('sha256=')) {
    return false;
  }

  const providedHex = signatureHeader.slice('sha256='.length).toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(providedHex)) {
    return false;
  }

  const expectedHex = createHmac('sha256', appSecret).update(rawBody, 'utf8').digest('hex');
  return constantTimeEquals(expectedHex, providedHex);
}

export function parseMetaSignedRequest(
  signedRequest: string,
  appSecret: string,
): { ok: true; payload: Record<string, unknown> } | { ok: false; reason: string } {
  if (!signedRequest || !appSecret) {
    return { ok: false, reason: 'Missing signed_request or app secret' };
  }

  const dotIdx = signedRequest.indexOf('.');
  if (dotIdx <= 0 || dotIdx === signedRequest.length - 1) {
    return { ok: false, reason: 'Malformed signed_request format' };
  }

  const encodedSig = signedRequest.slice(0, dotIdx);
  const encodedPayload = signedRequest.slice(dotIdx + 1);

  const expectedSig = createHmac('sha256', appSecret)
    .update(encodedPayload, 'utf8')
    .digest('base64url');

  // Normalize Meta's base64url padding if present
  const normalizedProvided = encodedSig.replace(/=+$/, '');
  if (!constantTimeEquals(expectedSig, normalizedProvided)) {
    return { ok: false, reason: 'Invalid signed_request signature' };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(encodedPayload, 'base64url').toString('utf8'));
  } catch {
    return { ok: false, reason: 'Invalid signed_request JSON payload' };
  }

  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    return { ok: false, reason: 'Invalid signed_request payload object' };
  }

  const payload = parsed as Record<string, unknown>;
  if (payload.algorithm !== undefined && String(payload.algorithm).toUpperCase() !== 'HMAC-SHA256') {
    return { ok: false, reason: 'Unsupported signed_request algorithm' };
  }

  return { ok: true, payload };
}
