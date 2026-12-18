import "server-only";
import { readServiceConnection, serviceFetch } from "@/lib/service-client";

const selectionService = {
  urlEnv: "SELECTION_SERVICE_URL",
  tokenEnv: "SELECTION_SERVICE_TOKEN",
  defaultUrl: "http://127.0.0.1:4103",
} as const;

export function selectionServiceConnection() {
  return readServiceConnection(selectionService);
}

export async function selectionServiceFetch(path: string, init?: RequestInit) {
  return serviceFetch(selectionService, path, init);
}
