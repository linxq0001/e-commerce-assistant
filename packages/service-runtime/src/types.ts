import type { IncomingMessage, Server, ServerResponse } from "node:http";
import type { DatabaseSync } from "node:sqlite";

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
  close: () => void;
}

export interface LocalWorker {
  close: () => void;
}

export interface ServiceProcessOptions {
  host: string;
  port: number;
}

export interface LocalServiceExtension {
  migrateDatabase?: (database: DatabaseSync) => void;
  extendOpenApi?: (document: Record<string, unknown>) => void;
  handleRequest?: (
    request: IncomingMessage,
    response: ServerResponse,
    database: DatabaseSync,
  ) => boolean | Promise<boolean>;
}
