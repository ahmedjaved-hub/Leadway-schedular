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
        accountId?: string;
        fileName?: string;
      };
    }
  | { ok: false; reason: string };
