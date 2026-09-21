import type { IncomingMessage, ServerResponse } from "node:http";
import { sendProblem } from "@commerce/service-runtime";
import { SelectionRequestError } from "./selection-errors.js";

export async function readRequestJson(request: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let byteSize = 0;
  for await (const chunk of request) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    chunks.push(buffer);
    byteSize += buffer.byteLength;
    if (byteSize > 1_000_000) throw new SelectionRequestError("invalid_request", "The request body is too large.", 400);
  }
  const text = Buffer.concat(chunks).toString("utf8").trim();
  if (!text) return {};
  try { return JSON.parse(text); }
  catch { throw new SelectionRequestError("invalid_request", "Provide valid JSON.", 400); }
}

export function sendSelectionError(response: ServerResponse, error: unknown): void {
  if (!(error instanceof SelectionRequestError)) throw error;
  sendProblem(response, {
    type: `urn:commerce-assistant:problem:${error.code}`,
    title: error.code.split("_").map((part) => part[0]!.toUpperCase() + part.slice(1)).join(" "),
    status: error.status,
    code: error.code,
    detail: error.message,
    retryable: false,
  });
}

export function parseBoundedInteger(value: string | null, fallback: number, maximum: number): number {
  const parsed = value === null ? fallback : Number(value);
  return Number.isInteger(parsed) && parsed >= 0 && parsed <= maximum ? parsed : fallback;
}
