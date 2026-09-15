export function redactSensitiveFields<T>(details: T): T {
  return redact(details) as T;
}

function redact(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(redact);
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(Object.entries(value as Record<string, unknown>).map(([key, item]) => [
    key,
    /authorization|cookie|password|secret|token|profile|path/i.test(key)
      ? "[REDACTED]"
      : redact(item),
  ]));
}
