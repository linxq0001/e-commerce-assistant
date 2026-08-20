export function redactSensitiveFields<T extends string | number | boolean | null>(
  details: Record<string, T>,
): Record<string, T | "[REDACTED]"> {
  return Object.fromEntries(Object.entries(details).map(([key, value]) => [
    key,
    /authorization|cookie|password|secret|token|profile|path/i.test(key) ? "[REDACTED]" : value,
  ]));
}
