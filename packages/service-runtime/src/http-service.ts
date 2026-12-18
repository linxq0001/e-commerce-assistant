import { timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import {
  getAsyncWorkerStatus,
  openAsyncServiceDatabase,
} from "./async-database.js";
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

  const database = await openAsyncServiceDatabase(definition, options, extension?.migrateDatabase);
  const server = createServiceHttpServer(definition, options.token, extension, {
    getWorkerState: () => getAsyncWorkerStatus(database),
    handleExtension: extension?.handleRequest
      ? (request, response) => extension.handleRequest!(request, response, database)
      : undefined,
  });

  return {
    server,
    close: () => database.close(),
  };
}

function createServiceHttpServer(
  definition: LocalServiceDefinition,
  token: string,
  extension: Pick<AsyncLocalServiceExtension, "extendOpenApi"> | undefined,
  handlers: {
    getWorkerState: () => Promise<"configured" | "ready"> | "configured" | "ready";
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

    if (request.method === "GET" && request.url === "/v1/health") {
      sendJson(response, 200, {
        service: definition.serviceName,
        status: "available",
        apiVersion: "v1",
        database: "ready",
        worker: await handlers.getWorkerState(),
      });
      return;
    }

    if (request.method === "GET" && request.url === "/v1/openapi.json") {
      sendJson(response, 200, createOpenApiDocument(definition, extension));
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

  const provided = Buffer.from(authorization.slice(prefix.length));
  const expected = Buffer.from(expectedToken);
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
