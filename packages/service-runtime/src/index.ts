import { timingSafeEqual } from "node:crypto";
import { mkdirSync } from "node:fs";
import { createServer, type Server, type ServerResponse } from "node:http";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

export interface LocalServiceOptions {
  dataDir: string;
  token: string;
}

export interface LocalWorkerOptions {
  dataDir: string;
}

export interface LocalServiceDefinition {
  serviceName: string;
  apiTitle: string;
}

export interface LocalService {
  server: Server;
  close: () => void;
}

export interface LocalWorker {
  close: () => void;
}

export interface ServiceProcessOptions {
  host: string;
  port: number;
}

interface ProblemDetails {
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
): LocalService {
  if (options.token.length === 0) {
    throw new Error("A non-empty service token is required.");
  }

  const database = openServiceDatabase(definition, options);

  const server = createServer((request, response) => {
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
      sendJson(response, 200, createOpenApiDocument(definition));
      return;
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

export function createLocalWorker(
  definition: LocalServiceDefinition,
  options: LocalWorkerOptions,
): LocalWorker {
  const database = openServiceDatabase(definition, options);
  const updateHeartbeat = database.prepare(`
    INSERT INTO worker_state (worker_id, heartbeat_at)
    VALUES ('primary', ?)
    ON CONFLICT(worker_id) DO UPDATE SET heartbeat_at = excluded.heartbeat_at
  `);

  const heartbeat = () => updateHeartbeat.run(new Date().toISOString());
  heartbeat();
  const interval = setInterval(heartbeat, 2_000);

  return {
    close: () => {
      clearInterval(interval);
      database.close();
    },
  };
}

export function migrateLocalService(
  definition: LocalServiceDefinition,
  options: LocalWorkerOptions,
): void {
  const database = openServiceDatabase(definition, options);
  database.close();
}

export async function runHttpServiceProcess(
  serviceName: string,
  service: LocalService,
  options: ServiceProcessOptions,
): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    service.server.once("error", reject);
    service.server.listen(options.port, options.host, () => {
      service.server.off("error", reject);
      const address = service.server.address();
      const port = typeof address === "object" && address ? address.port : options.port;
      console.info(
        JSON.stringify({
          event: "service_listening",
          service: serviceName,
          host: options.host,
          port,
        }),
      );
      resolve();
    });
  });

  await waitForShutdown(async () => {
    await new Promise<void>((resolve, reject) => {
      service.server.close((error) => (error ? reject(error) : resolve()));
    });
    service.close();
  });
}

export async function runWorkerProcess(
  serviceName: string,
  worker: LocalWorker,
): Promise<void> {
  console.info(JSON.stringify({ event: "worker_ready", service: serviceName }));
  await waitForShutdown(async () => worker.close());
}

export function parseServicePort(value: string | undefined, fallback: number): number {
  if (value === undefined) {
    return fallback;
  }

  const port = Number(value);
  if (!Number.isInteger(port) || port < 0 || port > 65_535) {
    throw new Error(`Invalid service port: ${value}`);
  }
  return port;
}

async function waitForShutdown(close: () => void | Promise<void>): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    let closing = false;
    const shutdown = () => {
      if (closing) {
        return;
      }
      closing = true;
      Promise.resolve(close()).then(resolve, reject);
    };

    process.once("SIGINT", shutdown);
    process.once("SIGTERM", shutdown);
  });
}

function openServiceDatabase(
  definition: LocalServiceDefinition,
  options: LocalWorkerOptions,
): DatabaseSync {
  mkdirSync(options.dataDir, { recursive: true });
  const database = new DatabaseSync(
    join(options.dataDir, `${definition.serviceName}.sqlite`),
  );
  database.exec("PRAGMA busy_timeout = 5000;");
  database.exec("PRAGMA journal_mode = WAL;");
  database.exec("PRAGMA foreign_keys = ON;");
  database.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version INTEGER PRIMARY KEY,
      applied_at TEXT NOT NULL
    ) STRICT;

    CREATE TABLE IF NOT EXISTS persisted_jobs (
      job_id TEXT PRIMARY KEY,
      kind TEXT NOT NULL,
      status TEXT NOT NULL,
      payload_json TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    ) STRICT;

    CREATE TABLE IF NOT EXISTS worker_state (
      worker_id TEXT PRIMARY KEY,
      heartbeat_at TEXT NOT NULL
    ) STRICT;

    INSERT OR IGNORE INTO schema_migrations (version, applied_at)
    VALUES (1, CURRENT_TIMESTAMP);
  `);
  return database;
}

function getWorkerStatus(database: DatabaseSync): "configured" | "ready" {
  const row = database
    .prepare(
      "SELECT heartbeat_at AS heartbeatAt FROM worker_state WHERE worker_id = 'primary'",
    )
    .get() as { heartbeatAt: string } | undefined;

  if (!row) {
    return "configured";
  }

  return Date.now() - Date.parse(row.heartbeatAt) <= 5_000
    ? "ready"
    : "configured";
}

function createOpenApiDocument(definition: LocalServiceDefinition): object {
  return {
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

function sendJson(
  response: ServerResponse,
  status: number,
  body: unknown,
): void {
  response.writeHead(status, { "content-type": "application/json; charset=utf-8" });
  response.end(JSON.stringify(body));
}

function sendProblem(response: ServerResponse, problem: ProblemDetails): void {
  response.writeHead(problem.status, {
    "content-type": "application/problem+json; charset=utf-8",
  });
  response.end(JSON.stringify(problem));
}
