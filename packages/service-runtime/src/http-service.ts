import { timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import {
  getAsyncWorkerStatus,
  listRegisteredWorkers,
  openAsyncServiceDatabase,
  type AsyncServiceDatabase,
} from "./async-database.js";
import {
  createHttpDbRpcHandler,
  type HttpDbRpcHandler,
} from "./http-db-rpc.js";
import {
  enqueuePersistedJob,
  getPersistedJob,
  listPersistedJobs,
  resumePersistedJob,
  type PersistedJobStatus,
} from "./job-queue.js";
import type {
  AsyncLocalServiceExtension,
  LocalService,
  LocalServiceDefinition,
  LocalServiceOptions,
} from "./types.js";

export interface ProblemDetails {
  type: string;
  title: string;
  status: number;
  code: string;
  detail: string;
  retryable: boolean;
}

export async function createAsyncLocalService(
  definition: LocalServiceDefinition,
  options: LocalServiceOptions,
  extension?: AsyncLocalServiceExtension,
): Promise<LocalService> {
  if (options.token.length === 0) {
    throw new Error("A non-empty service token is required.");
  }

  const internalApiToken = process.env.INTERNAL_API_TOKEN?.trim() ?? "";
  const dbRpcEnabled =
    process.env.ENABLE_INTERNAL_DB_RPC?.trim().toLowerCase() === "true"
    && internalApiToken.length > 0;
  const database = await openAsyncServiceDatabase(definition, options, extension?.migrateDatabase);
  const dbRpcHandler = dbRpcEnabled ? createHttpDbRpcHandler(database) : undefined;
  const server = createServiceHttpServer(definition, options.token, extension, {
    database,
    getWorkerState: () => getAsyncWorkerStatus(database),
    ...(dbRpcHandler ? { dbRpc: { handler: dbRpcHandler, internalToken: internalApiToken } } : {}),
    handleExtension: extension?.handleRequest
      ? (request, response) => extension.handleRequest!(request, response, database)
      : undefined,
  });

  return {
    server,
    close: async () => {
      await dbRpcHandler?.closeAllTransactions();
      await database.close();
    },
  };
}

function createServiceHttpServer(
  definition: LocalServiceDefinition,
  token: string,
  extension: Pick<AsyncLocalServiceExtension, "extendOpenApi"> | undefined,
  handlers: {
    database: AsyncServiceDatabase;
    getWorkerState: () => Promise<"configured" | "ready"> | "configured" | "ready";
    dbRpc?: { handler: HttpDbRpcHandler; internalToken: string };
    handleExtension?: ((request: IncomingMessage, response: ServerResponse) => boolean | Promise<boolean>) | undefined;
  },
) {
  return createServer(async (request, response) => {
    if (!hasValidToken(request.headers.authorization, token)) {
      sendProblem(response, {
        type: "urn:commerce-assistant:problem:authentication-required",
        title: "Authentication required",
        status: 401,
        code: "authentication_required",
        detail: "Provide a valid bearer token for this service.",
        retryable: false,
      });
      return;
    }

    const requestUrl = new URL(request.url ?? "/", "http://127.0.0.1");

    if (request.method === "GET" && requestUrl.pathname === "/v1/health") {
      sendJson(response, 200, {
        service: definition.serviceName,
        status: "available",
        apiVersion: "v1",
        database: "ready",
        worker: await handlers.getWorkerState(),
      });
      return;
    }

    if (request.method === "GET" && requestUrl.pathname === "/v1/openapi.json") {
      sendJson(response, 200, createOpenApiDocument(definition, extension));
      return;
    }

    if (request.method === "POST" && requestUrl.pathname === "/v1/internal/db/rpc" && handlers.dbRpc) {
      if (!hasValidInternalToken(request.headers["x-internal-token"], handlers.dbRpc.internalToken)) {
        sendProblem(response, {
          type: "urn:commerce-assistant:problem:internal-authentication-required",
          title: "Internal authentication required",
          status: 401,
          code: "internal_authentication_required",
          detail: "Provide a valid internal API token for this endpoint.",
          retryable: false,
        });
        return;
      }
      await handlers.dbRpc.handler.handleRequest(request, response);
      return;
    }

    if (await handleControlPlaneRequest(request, response, requestUrl, definition, handlers.database)) {
      return;
    }

    if (handlers.handleExtension) {
      try {
        if (await handlers.handleExtension(request, response)) {
          return;
        }
      } catch (error) {
        console.error(
          JSON.stringify({
            event: "service_request_error",
            service: definition.serviceName,
            method: request.method ?? null,
            url: request.url ?? null,
            error:
              error instanceof Error
                ? { name: error.name, message: error.message, stack: error.stack }
                : String(error),
          }),
        );
        sendProblem(response, {
          type: "urn:commerce-assistant:problem:internal-error",
          title: "Internal error",
          status: 500,
          code: "internal_error",
          detail: "The service could not complete the request.",
          retryable: true,
        });
        return;
      }
    }

    sendProblem(response, {
      type: "urn:commerce-assistant:problem:not-found",
      title: "Not found",
      status: 404,
      code: "not_found",
      detail: "The requested service resource does not exist.",
      retryable: false,
    });
  });
}

function createOpenApiDocument(
  definition: LocalServiceDefinition,
  extension?: Pick<AsyncLocalServiceExtension, "extendOpenApi">,
): object {
  const document: Record<string, unknown> = {
    openapi: "3.1.0",
    info: {
      title: definition.apiTitle,
      version: "1.0.0",
    },
    paths: {
      "/v1/health": {
        get: {
          operationId: "getHealth",
          security: [{ bearerAuth: [] }],
          responses: {
            "200": { description: "Service is available." },
            "401": { description: "Authentication is required." },
          },
        },
      },
      "/v1/openapi.json": {
        get: {
          operationId: "getOpenApiDocument",
          security: [{ bearerAuth: [] }],
          responses: {
            "200": { description: "The OpenAPI contract." },
            "401": { description: "Authentication is required." },
          },
        },
      },
    },
    components: {
      securitySchemes: {
        bearerAuth: {
          type: "http",
          scheme: "bearer",
        },
      },
    },
  };
  extension?.extendOpenApi?.(document);
  return document;
}

function hasValidToken(
  authorization: string | undefined,
  expectedToken: string,
): boolean {
  const prefix = "Bearer ";
  if (!authorization?.startsWith(prefix)) {
    return false;
  }

  return timingSafeSecretMatch(authorization.slice(prefix.length), expectedToken);
}

function hasValidInternalToken(
  header: string | string[] | undefined,
  expectedToken: string,
): boolean {
  if (typeof header !== "string" || header.length === 0) {
    return false;
  }
  return timingSafeSecretMatch(header, expectedToken);
}

function timingSafeSecretMatch(providedSecret: string, expectedSecret: string): boolean {
  const provided = Buffer.from(providedSecret);
  const expected = Buffer.from(expectedSecret);
  return provided.length === expected.length && timingSafeEqual(provided, expected);
}

export function sendJson(
  response: ServerResponse,
  status: number,
  body: unknown,
): void {
  response.writeHead(status, { "content-type": "application/json; charset=utf-8" });
  response.end(JSON.stringify(body));
}

export function sendProblem(response: ServerResponse, problem: ProblemDetails): void {
  response.writeHead(problem.status, {
    "content-type": "application/problem+json; charset=utf-8",
  });
  response.end(JSON.stringify(problem));
}

const VALID_JOB_STATUSES = new Set<PersistedJobStatus>([
  "queued",
  "running",
  "paused_auth",
  "completed",
  "failed",
]);

async function handleControlPlaneRequest(
  request: IncomingMessage,
  response: ServerResponse,
  requestUrl: URL,
  definition: LocalServiceDefinition,
  database: AsyncServiceDatabase,
): Promise<boolean> {
  if (request.method === "GET" && requestUrl.pathname === "/v1/control-plane/health") {
    const [workers, countRows] = await Promise.all([
      listRegisteredWorkers(database, 90_000),
      database.query<{ status: string; count: number }>(
        "SELECT status, COUNT(*)::int AS count FROM persisted_jobs GROUP BY status",
      ),
    ]);
    const counts = {
      queued: 0,
      running: 0,
      paused_auth: 0,
      completed: 0,
      failed: 0,
    };
    for (const row of countRows) {
      if (row.status in counts) {
        counts[row.status as keyof typeof counts] = Number(row.count) || 0;
      }
    }
    sendJson(response, 200, {
      service: definition.serviceName,
      workers,
      counts,
    });
    return true;
  }

  if (request.method === "GET" && requestUrl.pathname === "/v1/control-plane/jobs") {
    const rawStatus = requestUrl.searchParams.get("status")?.trim();
    const status = rawStatus && VALID_JOB_STATUSES.has(rawStatus as PersistedJobStatus)
      ? (rawStatus as PersistedJobStatus)
      : undefined;
    if (rawStatus && !status) {
      sendProblem(response, {
        type: "urn:commerce-assistant:problem:invalid-status",
        title: "Invalid job status",
        status: 400,
        code: "invalid_status",
        detail: `Unsupported job status: ${rawStatus}`,
        retryable: false,
      });
      return true;
    }
    const rawLimit = Number(requestUrl.searchParams.get("limit") ?? "50");
    const limit = Number.isFinite(rawLimit) ? rawLimit : 50;
    const [jobs, workers] = await Promise.all([
      listPersistedJobs(database, { ...(status ? { status } : {}), limit }),
      listRegisteredWorkers(database, 90_000),
    ]);
    sendJson(response, 200, {
      service: definition.serviceName,
      jobs,
      workers,
    });
    return true;
  }

  if (request.method === "POST" && requestUrl.pathname === "/v1/control-plane/jobs") {
    let body: {
      jobId?: unknown;
      kind?: unknown;
      payload?: unknown;
      requiredCapabilities?: unknown;
    };
    try {
      const chunks: Buffer[] = [];
      for await (const chunk of request) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      }
      body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as typeof body;
    } catch {
      sendProblem(response, {
        type: "urn:commerce-assistant:problem:invalid-json",
        title: "Invalid JSON",
        status: 400,
        code: "invalid_json",
        detail: "Request body must be valid JSON.",
        retryable: false,
      });
      return true;
    }
    const kind = typeof body.kind === "string" ? body.kind.trim() : "";
    if (!kind) {
      sendProblem(response, {
        type: "urn:commerce-assistant:problem:invalid-kind",
        title: "Invalid kind",
        status: 400,
        code: "invalid_kind",
        detail: "Job kind is required.",
        retryable: false,
      });
      return true;
    }
    const payload =
      body.payload && typeof body.payload === "object" && !Array.isArray(body.payload)
        ? (body.payload as Record<string, unknown>)
        : {};
    const requiredCapabilities = Array.isArray(body.requiredCapabilities)
      ? body.requiredCapabilities.map(String)
      : [];
    const jobId = typeof body.jobId === "string" && body.jobId.trim() ? body.jobId.trim() : undefined;
    const job = await enqueuePersistedJob(database, {
      ...(jobId ? { jobId } : {}),
      kind,
      payload,
      requiredCapabilities,
    });
    sendJson(response, 201, {
      service: definition.serviceName,
      job,
    });
    return true;
  }

  const resumeMatch = /^\/v1\/control-plane\/jobs\/([^/]+)\/resume$/.exec(requestUrl.pathname);
  if (request.method === "POST" && resumeMatch) {
    const jobId = decodeURIComponent(resumeMatch[1]!);
    const resumed = await resumePersistedJob(database, jobId);
    if (!resumed) {
      sendProblem(response, {
        type: "urn:commerce-assistant:problem:job-not-resumable",
        title: "Job not resumable",
        status: 404,
        code: "job_not_resumable",
        detail: `No paused_auth job found for ${jobId}.`,
        retryable: false,
      });
      return true;
    }
    const job = await getPersistedJob(database, jobId);
    sendJson(response, 200, {
      service: definition.serviceName,
      job,
    });
    return true;
  }

  return false;
}
