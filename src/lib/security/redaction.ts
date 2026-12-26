const SENSITIVE_KEY_PATTERN =
  /token|secret|password|passwd|authorization|cookie|api[-_]?key|service_role|private_key|x-leadway-signature|signed_request|credential/i;

function scrubString(input: string): string {
  return input
    .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [REDACTED]')
    .replace(/\bEAA[A-Za-z0-9_-]{20,}\b/g, '[REDACTED_META_TOKEN]')
    .replace(
      /([?&](?:access_token|refresh_token|fb_exchange_token|client_secret|api_key|apikey|token|secret|key|code)=)[^&\s]+/gi,
      '$1[REDACTED]',
    );
}

function redactInternal(value: unknown, seen: WeakSet<object>): unknown {
  if (typeof value === 'string') {
    return scrubString(value);
  }

  if (value === null || value === undefined || typeof value !== 'object') {
    return value;
  }

  if (seen.has(value)) {
    return '[Circular]';
  }
  seen.add(value);

  if (Array.isArray(value)) {
    return value.map((item) => redactInternal(item, seen));
  }

  if (value instanceof Error) {
    return {
      name: value.name,
      message: scrubString(value.message),
    };
  }

  const result: Record<string, unknown> = {};
  for (const [key, val] of Object.entries(value as Record<string, unknown>)) {
    if (SENSITIVE_KEY_PATTERN.test(key)) {
      result[key] = '[REDACTED]';
    } else {
      result[key] = redactInternal(val, seen);
    }
  }
  return result;
}

export function redactSensitive<T>(value: T): T {
  return redactInternal(value, new WeakSet<object>()) as T;
}
