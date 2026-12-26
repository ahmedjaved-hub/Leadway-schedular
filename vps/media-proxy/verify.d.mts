export interface SignProxyTokenInput {
  fileId: string;
  purpose: 'preview' | 'download' | 'ig_publish';
  secret: string;
  ttlSeconds?: number;
  accountId?: string;
  fileName?: string;
  jti?: string;
  nowSec?: number;
}

export function signProxyToken(input: SignProxyTokenInput): {
  token: string;
  jti: string;
  exp: number;
};

export function revokeProxyToken(jti: string, expSec?: number): void;

export function clearRevokedProxyTokens(): void;

export function verifyProxyToken(
  token: string,
  expectedFileId: string,
  secret: string,
  nowSec?: number,
):
  | {
      ok: true;
      payload: {
        fileId: string;
        purpose: 'preview' | 'download' | 'ig_publish';
        exp: number;
        jti?: string;
        accountId?: string;
        fileName?: string;
      };
    }
  | { ok: false; reason: string };

export function verifyWebhookSignature(input: {
  body: string;
  timestampHeader: string | null | undefined;
  signatureHeader: string | null | undefined;
  secret: string;
  nowMs?: number;
  maxSkewSec?: number;
}): boolean;
