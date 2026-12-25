const SENSITIVE_KEY_PATTERN =
  /token|secret|password|passwd|authorization|cookie|api_?key|service_role|private_key/i;

function redactInternal(value: unknown, seen: WeakSet<object>): unknown {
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
      message: value.message,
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
