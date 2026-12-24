import type { Context } from "hono";
import { SelectionRequestError } from "../errors.js";

export async function readJsonBody(c: Context): Promise<unknown> {
  const rawText = (await c.req.text()).trim();
  if (!rawText) return {};
  try {
    return JSON.parse(rawText) as unknown;
  } catch {
    throw new SelectionRequestError("invalid_request", "Provide valid JSON.", 400);
  }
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
