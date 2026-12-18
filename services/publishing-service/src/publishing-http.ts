import type { IncomingMessage, ServerResponse } from "node:http";
import type { AsyncServiceDatabase } from "@commerce/service-runtime";
import { sendProblem } from "@commerce/service-runtime";
import type { PublishingAiBoundary } from "./publishing-ai.js";
import type { PublishingAdapters } from "./publishing-browser.js";
import type { CollectionServiceConnection } from "./collection-service-import.js";
import type { SelectionServiceConnection } from "./selection-service-client.js";
import type { StoreServiceClient } from "./store-service-client.js";
import { PublishingRequestError } from "./target-store.js";
import type { PlatformDraftAiBoundary } from "./platform-draft-ai.js";

export interface PublishingRouteDependencies {
  dataDir: string;
  adapters: PublishingAdapters;
  now: () => Date;
  ai: PublishingAiBoundary | undefined;
  categoryAi: PlatformDraftAiBoundary | undefined;
  collectionService: CollectionServiceConnection | undefined;
  selectionService?: SelectionServiceConnection | undefined;
  storeService: StoreServiceClient | undefined;
  imageGenConfigured?: boolean | undefined;
}

export interface PublishingHttpContext {
  request: IncomingMessage;
  response: ServerResponse;
  database: AsyncServiceDatabase;
  url: URL;
  dependencies: PublishingRouteDependencies;
}

export type PublishingHttpHandler = (context: PublishingHttpContext) => Promise<boolean>;

export async function readRequestJson(request: IncomingMessage): Promise<unknown> {
  return JSON.parse(new TextDecoder().decode(await readRequestBody(request)));
}

export async function readRequestBody(request: IncomingMessage): Promise<Uint8Array> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  return Buffer.concat(chunks);
}

export function requestProblem(
  code: string,
  detail: string,
  status: 400 | 409,
  retryable = false,
) {
  return {
    type: `urn:commerce-assistant:problem:${code}`,
    title: status === 400 ? "Invalid request" : "Publishing conflict",
    status,
    code,
    detail,
    retryable,
  };
}

export function sendPublishingError(response: ServerResponse, error: unknown): void {
  if (!(error instanceof PublishingRequestError)) throw error;
  sendProblem(response, {
    type: `urn:commerce-assistant:problem:${error.code}`,
    title: "Publishing request failed",
    status: error.status,
    code: error.code,
    detail: error.message,
    retryable: error.status === 409,
  });
}
