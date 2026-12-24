import "server-only";

export interface ServiceConnectionConfig {
  baseUrl: string;
  token: string;
}

export interface ServiceClientDescriptor {
  apiPrefix: string;
  defaultReadTimeoutMs?: number;
  defaultWriteTimeoutMs?: number;
}

const DEFAULT_API_ORIGIN = ["http://", "127.0.0.1", ":4000"].join("");

export function readApiBaseUrl(): string {
  const configured = (
    process.env.API_BASE_URL ?? process.env.NEXT_PUBLIC_API_BASE_URL ?? ""
  ).trim();
  return (configured || DEFAULT_API_ORIGIN).replace(/\/+$/, "");
}

export function readControlPlaneToken(): string {
  return (
    process.env.CONTROL_PLANE_ACCESS_TOKEN
    ?? process.env.INTERNAL_API_TOKEN
    ?? ""
  ).trim();
}

export function readServiceConnection(
  descriptor: Pick<ServiceClientDescriptor, "apiPrefix">,
): ServiceConnectionConfig {
  const prefix = descriptor.apiPrefix.startsWith("/")
    ? descriptor.apiPrefix
    : `/${descriptor.apiPrefix}`;
  return {
    baseUrl: `${readApiBaseUrl()}${prefix}`,
    token: readControlPlaneToken(),
  };
}

function normalizeDomainPath(apiPrefix: string, rawPath: string): string {
  const normalizedPrefix = apiPrefix.replace(/\/+$/, "");
  let path = rawPath.startsWith("/") ? rawPath : `/${rawPath}`;

  if (path.startsWith("/api/")) {
    return path;
  }

  if (normalizedPrefix === "/api/collection") {
    path = path
      .replace(/^\/v1\/collection-connections\b/, "/connections")
      .replace(/^\/v1\/collection-batches\b/, "/batches")
      .replace(/^\/v1\/collection-items\b/, "/items")
      .replace(/^\/v1\//, "/");
    return `${normalizedPrefix}${path}`;
  }

  if (normalizedPrefix === "/api/stores") {
    if (path.startsWith("/v1/browser-settings") || path.startsWith("/v1/browser-providers")) {
      return `/api${path.replace(/^\/v1/, "")}`;
    }
    if (path.startsWith("/v1/stores")) {
      return `/api${path.replace(/^\/v1/, "")}`;
    }
    return `${normalizedPrefix}${path.replace(/^\/v1/, "")}`;
  }

  if (normalizedPrefix === "/api/selection") {
    if (path.startsWith("/v2/radar")) {
      return `/api/selection${path.replace(/^\/v2/, "")}`;
    }
    return `${normalizedPrefix}${path.replace(/^\/v1/, "")}`;
  }

  return `${normalizedPrefix}${path.replace(/^\/v1/, "")}`;
}

export function serviceFetch(
  descriptor: ServiceClientDescriptor,
  path: string,
  init?: RequestInit,
): Promise<Response> {
  const method = (init?.method ?? "GET").toUpperCase();
  const isRead = method === "GET" || method === "HEAD";
  const timeoutMs = isRead
    ? (descriptor.defaultReadTimeoutMs ?? 30_000)
    : (descriptor.defaultWriteTimeoutMs ?? 180_000);
  const token = readControlPlaneToken();
  const internalToken = process.env.INTERNAL_API_TOKEN?.trim();
  const targetPath = normalizeDomainPath(descriptor.apiPrefix, path);

  return fetch(`${readApiBaseUrl()}${targetPath}`, {
    ...init,
    headers: {
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(internalToken ? { "x-internal-token": internalToken } : {}),
      ...init?.headers,
    },
    cache: "no-store",
    signal: init?.signal ?? AbortSignal.timeout(timeoutMs),
  });
}
