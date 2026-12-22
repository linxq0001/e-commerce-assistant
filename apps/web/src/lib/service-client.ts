import "server-only";
import { readCloudflareAccessHeaders } from "./tunnel-auth-headers";

export interface ServiceConnectionConfig {
  baseUrl: string;
  token: string;
}

export interface ServiceClientDescriptor {
  urlEnv: string;
  tokenEnv: string;
  defaultUrl: string;
  defaultReadTimeoutMs?: number;
  defaultWriteTimeoutMs?: number;
}

export function readServiceConnection(
  descriptor: Pick<ServiceClientDescriptor, "urlEnv" | "tokenEnv" | "defaultUrl">,
): ServiceConnectionConfig {
  return {
    baseUrl: (process.env[descriptor.urlEnv] ?? descriptor.defaultUrl).replace(/\/$/, ""),
    token: process.env[descriptor.tokenEnv] ?? "",
  };
}

export function serviceFetch(
  descriptor: ServiceClientDescriptor,
  path: string,
  init?: RequestInit,
): Promise<Response> {
  const connection = readServiceConnection(descriptor);
  const method = (init?.method ?? "GET").toUpperCase();
  const isRead = method === "GET" || method === "HEAD";
  const timeoutMs = isRead
    ? (descriptor.defaultReadTimeoutMs ?? 30_000)
    : (descriptor.defaultWriteTimeoutMs ?? 180_000);
  return fetch(`${connection.baseUrl}${path}`, {
    ...init,
    headers: {
      ...readCloudflareAccessHeaders(),
      authorization: `Bearer ${connection.token}`,
      ...init?.headers,
    },
    cache: "no-store",
    signal: init?.signal ?? AbortSignal.timeout(timeoutMs),
  });
}
