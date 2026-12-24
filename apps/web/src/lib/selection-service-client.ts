import "server-only";
import { readServiceConnection, serviceFetch } from "@/lib/service-client";

const selectionService = {
  apiPrefix: "/api/selection",
} as const;

export function selectionServiceConnection() {
  return readServiceConnection(selectionService);
}

export async function selectionServiceFetch(path: string, init?: RequestInit) {
  return serviceFetch(selectionService, path, init);
}
