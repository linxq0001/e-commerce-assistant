import { hc } from "hono/client";
import type { AppType } from "@commerce/api/app";

const DEFAULT_BROWSER_BASE = "";

export function getPublicApiBaseUrl(): string {
  const configured = process.env.NEXT_PUBLIC_API_BASE_URL?.trim();
  return configured ? configured.replace(/\/+$/, "") : DEFAULT_BROWSER_BASE;
}

export function createApiRpcClient(baseUrl: string = getPublicApiBaseUrl()) {
  return hc<AppType>(baseUrl, {
    init: {
      credentials: "include",
    },
  });
}

export const apiRpc = createApiRpcClient();

export class ApiClientError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = "ApiClientError";
    this.status = status;
    this.code = code;
  }
}

export async function apiJsonFetch<T>(
  path: string,
  init: RequestInit = {},
): Promise<T> {
  const baseUrl = getPublicApiBaseUrl();
  const normalizedPath = path.startsWith("/") ? path : `/${path}`;
  const response = await fetch(`${baseUrl}${normalizedPath}`, {
    credentials: "include",
    cache: "no-store",
    ...init,
    headers: {
      ...(init.body && !(init.body instanceof FormData)
        ? { "content-type": "application/json" }
        : {}),
      ...init.headers,
    },
  });

  const text = await response.text();
  let parsed: unknown = null;
  if (text) {
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = null;
    }
  }

  if (!response.ok) {
    const body =
      parsed && typeof parsed === "object"
        ? (parsed as Record<string, unknown>)
        : {};
    const code =
      typeof body.code === "string" ? body.code : `http_${response.status}`;
    const detail =
      typeof body.detail === "string"
        ? body.detail
        : text || `API request failed (${response.status})`;
    throw new ApiClientError(response.status, code, detail);
  }

  return parsed as T;
}
