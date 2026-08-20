import { timingSafeEqual } from "node:crypto";
import { createServer, type ServerResponse } from "node:http";
import {
  getWorkerStatus,
  openServiceDatabase,
} from "./service-database.js";
import type {
  LocalService,
  LocalServiceDefinition,
  LocalServiceExtension,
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

export function createLocalService(
  definition: LocalServiceDefinition,
  options: LocalServiceOptions,
  extension?: LocalServiceExtension,
): LocalService {
  if (options.token.length === 0) {
    throw new Error("A non-empty service token is required.");
  }

  const database = openServiceDatabase(definition, options);
  extension?.migrateDatabase?.(database);

  const server = createServer(async (request, response) => {
    if (!hasValidToken(request.headers.authorization, options.token)) {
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
        worker: getWorkerStatus(database),
      });
      return;
    }

    if (request.method === "GET" && request.url === "/v1/openapi.json") {
      sendJson(response, 200, createOpenApiDocument(definition, extension));
      return;
    }

    if (extension?.handleRequest) {
      try {
        if (await extension.handleRequest(request, response, database)) {
          return;
        }
      } catch {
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

  return {
    server,
    close: () => database.close(),
  };
}

function createOpenApiDocument(
  definition: LocalServiceDefinition,
  extension?: LocalServiceExtension,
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
