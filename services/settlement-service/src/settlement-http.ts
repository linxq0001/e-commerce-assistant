import type { IncomingMessage, ServerResponse } from "node:http";
import { sendProblem } from "@commerce/service-runtime";
import { SettlementRequestError } from "./settlement-errors.js";

/** 官方订单导出与货代台账都是几十到几百 KB 的表格，留出充裕余量即可。 */
const maximumUploadBytes = 20 * 1024 * 1024;

export async function readRequestBytes(request: IncomingMessage): Promise<Uint8Array> {
  const chunks: Buffer[] = [];
  let byteSize = 0;
  for await (const chunk of request) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    chunks.push(buffer);
    byteSize += buffer.byteLength;
    if (byteSize > maximumUploadBytes) {
      throw new SettlementRequestError("invalid_request", "The uploaded file is larger than 20 MB.", 400);
    }
  }
  if (byteSize === 0) {
    throw new SettlementRequestError("invalid_request", "Provide the exported file as the request body.", 400);
  }
  return Buffer.concat(chunks);
}

export async function readRequestJson(request: IncomingMessage): Promise<Record<string, unknown>> {
  const bytes = await readRequestBytes(request);
  const text = Buffer.from(bytes).toString("utf8").trim();
  if (!text) return {};
  try {
    const parsed: unknown = JSON.parse(text);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new SettlementRequestError("invalid_request", "Provide a JSON object.", 400);
    }
    return parsed as Record<string, unknown>;
  } catch (error) {
    if (error instanceof SettlementRequestError) throw error;
    throw new SettlementRequestError("invalid_request", "Provide valid JSON.", 400);
  }
}

export function readUploadedFileName(request: IncomingMessage, fallback: string): string {
  return readEncodedHeader(request, "x-file-name") || fallback;
}

export function readEncodedHeader(request: IncomingMessage, name: string): string {
  const header = request.headers[name];
  const value = Array.isArray(header) ? header[0] : header;
  if (!value) return "";
  try {
    return decodeURIComponent(value).trim();
  } catch {
    throw new SettlementRequestError("invalid_request", `The ${name} header is not valid.`, 400);
  }
}

export function sendSettlementError(response: ServerResponse, error: unknown): void {
  if (!(error instanceof SettlementRequestError)) throw error;
  sendProblem(response, {
    type: `urn:commerce-assistant:problem:${error.code}`,
    title: error.code.split("_").map((part) => part[0]!.toUpperCase() + part.slice(1)).join(" "),
    status: error.status,
    code: error.code,
    detail: error.message,
    retryable: error.code === "selection_service_unavailable",
  });
}

export function parseBoundedInteger(value: string | null, fallback: number, maximum: number): number {
  const parsed = value === null ? fallback : Number(value);
  return Number.isInteger(parsed) && parsed >= 0 && parsed <= maximum ? parsed : fallback;
}
