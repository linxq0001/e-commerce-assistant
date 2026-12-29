import type { Context } from "hono";
import { PublishingRequestError } from "../target-store.js";

export async function readJsonBody(c: Context): Promise<unknown> {
  const rawText = (await c.req.text()).trim();
  if (!rawText) return {};
  try {
    return JSON.parse(rawText) as unknown;
  } catch {
    throw new PublishingRequestError("invalid_request", "Provide valid JSON.", 400);
  }
}

export async function readBinaryBody(c: Context): Promise<Uint8Array> {
  return new Uint8Array(await c.req.arrayBuffer());
}

export function asObject(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

export function parseBoundedInteger(raw: string | undefined, fallback: number, max: number): number {
  if (!raw) return fallback;
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed < 0 || parsed > max) return fallback;
  return parsed;
}

export function requireIdempotencyKey(c: Context, body?: unknown): string {
  const fromHeader = c.req.header("idempotency-key")?.trim();
  const bodyObj = asObject(body);
  const fromBody = typeof bodyObj.idempotencyKey === "string" ? bodyObj.idempotencyKey.trim() : "";
  const key = fromHeader || fromBody;
  if (!key) {
    throw new PublishingRequestError("idempotency_key_required", "Provide Idempotency-Key.", 400);
  }
  return key;
}
