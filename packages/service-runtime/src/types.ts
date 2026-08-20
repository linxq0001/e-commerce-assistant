import type { Server } from "node:http";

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
