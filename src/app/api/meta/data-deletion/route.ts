import { NextResponse } from 'next/server';
import { getServerEnv } from '@/lib/env';
import { handleMetaDataDeletion } from '@/lib/meta/data-deletion';
import { redactSensitive } from '@/lib/security/redaction';

export async function POST(request: Request) {
  try {
    const env = getServerEnv();
    let signedRequest: string | null = null;

    const contentType = request.headers.get('content-type') ?? '';
    if (contentType.includes('application/x-www-form-urlencoded')) {
      const text = await request.text();
      signedRequest = new URLSearchParams(text).get('signed_request');
    } else if (contentType.includes('multipart/form-data')) {
      const formData = await request.formData();
      const raw = formData.get('signed_request');
      signedRequest = typeof raw === 'string' ? raw : null;
    } else if (contentType.includes('application/json')) {
      const json = (await request.json()) as { signed_request?: unknown };
      signedRequest = typeof json.signed_request === 'string' ? json.signed_request : null;
    }

    const result = handleMetaDataDeletion(
      signedRequest,
      env.META_APP_SECRET,
      env.NEXT_PUBLIC_APP_URL,
    );

    if (result.status !== 200) {
      console.error('[meta/data-deletion] rejected callback:', redactSensitive(result.body));
    }

    return NextResponse.json(result.body, { status: result.status });
  } catch (err) {
    console.error(
      '[meta/data-deletion] unexpected error:',
      redactSensitive(err instanceof Error ? { message: err.message } : { error: 'unknown' }),
    );
    return NextResponse.json({ error: 'Unable to process data deletion callback' }, { status: 500 });
  }
}
