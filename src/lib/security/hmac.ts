import { createHmac, timingSafeEqual } from 'node:crypto';

export type MediaProxyPurpose = 'preview' | 'download' | 'ig_publish';

export interface MediaProxyTokenPayload {
  fileId: string;
  purpose: MediaProxyPurpose;
  exp: number;
  accountId?: string;
  fileName?: string;
}

function constantTimeEquals(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}

export function signN8nWebhook(body: string, timestampSec: number, secret: string): string {
  return createHmac('sha256', secret)
    .update(`${timestampSec}.${body}`, 'utf8')
    .digest('hex');
}

export function verifyN8nWebhook(input: {
  body: string;
  timestampHeader: string | null;
  signatureHeader: string | null;
  secret: string;
  nowMs?: number;
  maxSkewSec?: number;
}): boolean {
  const { body, timestampHeader, signatureHeader, secret, nowMs = Date.now(), maxSkewSec = 300 } = input;
  if (!timestampHeader || !signatureHeader || !secret) return false;

  if (!/^\d+$/.test(timestampHeader)) return false;
  const tsSec = Number.parseInt(timestampHeader, 10);
  const nowSec = Math.floor(nowMs / 1000);
  if (Math.abs(nowSec - tsSec) > maxSkewSec) return false;

  const expected = signN8nWebhook(body, tsSec, secret);
  return constantTimeEquals(expected, signatureHeader);
}

export function mintMediaProxyToken(payload: MediaProxyTokenPayload, secret: string): string {
  const encodedPayload = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const signature = createHmac('sha256', secret).update(encodedPayload, 'utf8').digest('base64url');
  return `${encodedPayload}.${signature}`;
}

export function verifyMediaProxyToken(
  token: string,
  expectedFileId: string,
  secret: string,
  nowSec: number = Math.floor(Date.now() / 1000),
): { ok: true; payload: MediaProxyTokenPayload } | { ok: false; reason: string } {
  if (!token || !secret || !expectedFileId) {
    return { ok: false, reason: 'Missing token, fileId, or secret' };
  }

  const parts = token.split('.');
  if (parts.length !== 2) {
    return { ok: false, reason: 'Malformed token format' };
  }

  const [encodedPayload, providedSig] = parts;
  const expectedSig = createHmac('sha256', secret).update(encodedPayload, 'utf8').digest('base64url');
  if (!constantTimeEquals(expectedSig, providedSig)) {
    return { ok: false, reason: 'Invalid token signature' };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(encodedPayload, 'base64url').toString('utf8'));
  } catch {
    return { ok: false, reason: 'Invalid token JSON payload' };
  }

  if (
    typeof parsed !== 'object' ||
    parsed === null ||
    typeof (parsed as MediaProxyTokenPayload).fileId !== 'string' ||
    typeof (parsed as MediaProxyTokenPayload).exp !== 'number' ||
    !['preview', 'download', 'ig_publish'].includes((parsed as MediaProxyTokenPayload).purpose) ||
    ((parsed as MediaProxyTokenPayload).accountId !== undefined &&
      typeof (parsed as MediaProxyTokenPayload).accountId !== 'string') ||
    ((parsed as MediaProxyTokenPayload).fileName !== undefined &&
      typeof (parsed as MediaProxyTokenPayload).fileName !== 'string')
  ) {
    return { ok: false, reason: 'Invalid token claims' };
  }

  const payload = parsed as MediaProxyTokenPayload;
  if (payload.fileId !== expectedFileId) {
    return { ok: false, reason: 'Token fileId mismatch' };
  }

  if (payload.exp < nowSec) {
    return { ok: false, reason: 'Token expired' };
  }

  return { ok: true, payload };
}
