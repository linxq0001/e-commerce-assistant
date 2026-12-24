import type { IncomingMessage, ServerResponse } from "node:http";
import { sendProblem } from "@commerce/service-runtime";
import { CollectionRequestError } from "./collection-store.js";

export async function readRequestJson(
  request: IncomingMessage,
  maxBytes = 1_000_000,
): Promise<unknown> {
  const chunks: Buffer[] = [];
  let byteSize = 0;
  for await (const chunk of request) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    chunks.push(buffer);
    byteSize += buffer.byteLength;
    if (byteSize > maxBytes) {
      throw new CollectionRequestError("invalid_request", "The request body is too large.", 400);
    }
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new CollectionRequestError("invalid_request", "Provide valid JSON.", 400);
  }
}

export async function readRequestBody(request: IncomingMessage): Promise<Uint8Array> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  return Buffer.concat(chunks);
}

export function sendCollectionError(response: ServerResponse, error: unknown): void {
  if (!(error instanceof CollectionRequestError)) throw error;
  sendProblem(response, {
    type: `urn:commerce-assistant:problem:${error.code}`,
    title: error.code.split("_").map((part) => part[0]!.toUpperCase() + part.slice(1)).join(" "),
    status: error.status,
    code: error.code,
    detail: error.message,
    retryable: false,
  });
}

export function sendNotFound(response: ServerResponse, detail: string): void {
  sendProblem(response, {
    type: "urn:commerce-assistant:problem:not-found",
    title: "Not found",
    status: 404,
    code: "not_found",
    detail,
    retryable: false,
  });
}

export function parseBoundedInteger(
  value: string | null,
  fallback: number,
  maximum: number,
): number {
  const parsed = value === null ? fallback : Number(value);
  return Number.isInteger(parsed) && parsed >= 0 && parsed <= maximum
    ? parsed
    : fallback;
}
