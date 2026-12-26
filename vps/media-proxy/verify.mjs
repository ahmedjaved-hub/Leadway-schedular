import { createHmac, timingSafeEqual } from 'node:crypto';

function constantTimeEquals(a, b) {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}

export function verifyProxyToken(
  token,
  expectedFileId,
  secret,
  nowSec = Math.floor(Date.now() / 1000),
) {
  if (!token || !expectedFileId || !secret) {
    return { ok: false, reason: 'Missing token, fileId, or secret' };
  }

  const parts = String(token).split('.');
  if (parts.length !== 2) {
    return { ok: false, reason: 'Malformed token format' };
  }

  const [encodedPayload, providedSig] = parts;
  const expectedSig = createHmac('sha256', secret)
    .update(encodedPayload, 'utf8')
    .digest('base64url');

  if (!constantTimeEquals(expectedSig, providedSig)) {
    return { ok: false, reason: 'Invalid token signature' };
  }

  let payload;
  try {
    payload = JSON.parse(Buffer.from(encodedPayload, 'base64url').toString('utf8'));
  } catch {
    return { ok: false, reason: 'Invalid token JSON payload' };
  }

  if (
    typeof payload !== 'object' ||
    payload === null ||
    typeof payload.fileId !== 'string' ||
    typeof payload.exp !== 'number' ||
    !['preview', 'download', 'ig_publish'].includes(payload.purpose) ||
    (payload.accountId !== undefined && typeof payload.accountId !== 'string') ||
    (payload.fileName !== undefined && typeof payload.fileName !== 'string')
  ) {
    return { ok: false, reason: 'Invalid token claims' };
  }

  if (payload.fileId !== expectedFileId) {
    return { ok: false, reason: 'Token fileId mismatch' };
  }

  if (payload.exp < nowSec) {
    return { ok: false, reason: 'Token expired' };
  }

  return { ok: true, payload };
}

export function verifyWebhookSignature({
  body,
  timestampHeader,
  signatureHeader,
  secret,
  nowMs = Date.now(),
  maxSkewSec = 300,
}) {
  if (!timestampHeader || !signatureHeader || !secret) return false;
  if (!/^\d+$/.test(String(timestampHeader))) return false;
  const tsSec = Number.parseInt(String(timestampHeader), 10);
  const nowSec = Math.floor(nowMs / 1000);
  if (Math.abs(nowSec - tsSec) > maxSkewSec) return false;

  const expected = createHmac('sha256', secret)
    .update(`${tsSec}.${body}`, 'utf8')
    .digest('hex');
  return constantTimeEquals(expected, String(signatureHeader));
}
