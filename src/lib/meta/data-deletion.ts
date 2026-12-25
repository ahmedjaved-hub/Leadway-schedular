import { randomUUID } from 'node:crypto';
import { parseMetaSignedRequest } from '@/lib/security/meta-signature';

const DELETION_CODE_PATTERN = /^lw_del_[a-f0-9]{16}$/;

export function isValidDeletionCode(code: string | null | undefined): boolean {
  return typeof code === 'string' && DELETION_CODE_PATTERN.test(code);
}

export function handleMetaDataDeletion(
  signedRequest: string | null,
  appSecret: string,
  appUrl: string,
): { status: number; body: Record<string, unknown> } {
  if (!signedRequest || !appSecret) {
    return {
      status: 400,
      body: { error: 'Missing signed_request or Meta app configuration' },
    };
  }

  const parsed = parseMetaSignedRequest(signedRequest, appSecret);
  if (!parsed.ok) {
    return {
      status: 400,
      body: { error: parsed.reason },
    };
  }

  const confirmationCode = `lw_del_${randomUUID().replace(/-/g, '').slice(0, 16)}`;
  const normalizedBase = appUrl.replace(/\/+$/, '');
  return {
    status: 200,
    body: {
      url: `${normalizedBase}/privacy?deletion=${confirmationCode}`,
      confirmation_code: confirmationCode,
    },
  };
}
