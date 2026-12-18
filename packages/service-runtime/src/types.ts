import type { IncomingMessage, Server, ServerResponse } from "node:http";
import type { AsyncServiceDatabase } from "./async-database.js";

export interface LocalServiceOptions {
  dataDir: string;
  databaseUrl?: string;
  token: string;
}

export interface LocalWorkerOptions {
  dataDir: string;
  databaseUrl?: string;
}

export interface LocalServiceDefinition {
  serviceName: string;
  apiTitle: string;
}

export interface LocalService {
  server: Server;
  close: () => void | Promise<void>;
}

export interface LocalWorker {
  close: () => void | Promise<void>;
}

export interface ServiceProcessOptions {
  host: string;
  port: number;
}

export interface AsyncLocalServiceExtension {
  migrateDatabase?: (database: AsyncServiceDatabase) => Promise<void> | void;
  extendOpenApi?: (document: Record<string, unknown>) => void;
  handleRequest?: (
    request: IncomingMessage,
    response: ServerResponse,
    database: AsyncServiceDatabase,
  ) => boolean | Promise<boolean>;
}
