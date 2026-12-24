import "server-only";
import { readServiceConnection, serviceFetch } from "@/lib/service-client";

const storeService = {
  urlEnv: "STORE_SERVICE_URL",
  tokenEnv: "STORE_SERVICE_TOKEN",
  defaultUrl: "http://127.0.0.1:4104",
} as const;

function sheinOpenApiServiceDescriptor() {
  const hasDedicated = Boolean(process.env.SHEIN_OPENAPI_SERVICE_URL?.trim());
  return {
    urlEnv: hasDedicated ? "SHEIN_OPENAPI_SERVICE_URL" : "STORE_SERVICE_URL",
    tokenEnv: "STORE_SERVICE_TOKEN",
    defaultUrl: "http://127.0.0.1:4104",
  };
}

export interface ManagedStore {
  storeId: string;
  name: string;
  platform: string;
  platformStoreId: string;
  connectionStatus: string;
  proxyUrl: string | null;
  createdAt: string;
  submissionMode?: string;
  firstListingEnabled?: boolean;
  defaults?: Record<string, string>;
  browserBindings?: Record<string, {
    externalStoreId: string;
    externalStoreName: string;
    verifiedAt: string;
  }>;
  openApiReady?: boolean;
  openApi?: {
    openKeyId: string;
    environment: "prod" | "test";
    authorizedAt: string;
  } | null;
  /** 仍在进行的或最近需要关注的店铺连接恢复；店铺服务是它唯一的来源。 */
  connectionRecovery?: {
    recoveryId: string;
    status: string;
    detailCode: string | null;
    attempts: number;
    lastCheckedAt: string | null;
    nextCheckAt: string | null;
    endedAt?: string | null;
  } | null;
}

export interface BrowserSettings {
  activeProvider: "cloak" | "ziniao";
  availableProviders: Array<"cloak" | "ziniao">;
}

export interface ZiniaoStoreOption {
  externalStoreId: string;
  name: string;
}

export function storeServiceConnection() {
  return readServiceConnection(storeService);
}

export function storeServiceFetch(path: string, init?: RequestInit): Promise<Response> {
  const internalToken = process.env.INTERNAL_API_TOKEN?.trim();
  const headers = internalToken
    ? { "x-internal-token": internalToken, ...init?.headers }
    : init?.headers;
  return serviceFetch(storeService, path, {
    ...init,
    ...(headers ? { headers } : {}),
  });
}

export function sheinOpenApiServiceFetch(path: string, init?: RequestInit): Promise<Response> {
  const internalToken = process.env.INTERNAL_API_TOKEN?.trim();
  const headers = internalToken
    ? { "x-internal-token": internalToken, ...init?.headers }
    : init?.headers;
  return serviceFetch(sheinOpenApiServiceDescriptor(), path, {
    ...init,
    ...(headers ? { headers } : {}),
  });
}

export async function loadManagedStores(): Promise<{ available: boolean; stores: ManagedStore[] }> {
  try {
    const response = await sheinOpenApiServiceFetch("/v1/stores");
    if (!response.ok) throw new Error("Store service unavailable");
    const body = await response.json() as { items?: unknown };
    return { available: true, stores: Array.isArray(body.items) ? body.items as ManagedStore[] : [] };
  } catch {
    return { available: false, stores: [] };
  }
}

export async function loadBrowserSettings(): Promise<BrowserSettings | undefined> {
  try {
    const response = await storeServiceFetch("/v1/browser-settings");
    return response.ok ? await response.json() as BrowserSettings : undefined;
  } catch { return undefined; }
}

export async function loadZiniaoStores(): Promise<{
  available: boolean;
  stores: ZiniaoStoreOption[];
  diagnostic?: string;
}> {
  try {
    const response = await storeServiceFetch("/v1/browser-providers/ziniao/stores");
    if (!response.ok) {
      const body = await response.json() as { detail?: string };
      return { available: false, stores: [], diagnostic: body.detail ?? "紫鸟 CLI 或 ZClaw Bridge 不可用。" };
    }
    const body = await response.json() as { items?: ZiniaoStoreOption[] };
    return { available: true, stores: Array.isArray(body.items) ? body.items : [] };
  } catch {
    return { available: false, stores: [], diagnostic: "无法连接紫鸟 CLI 或 ZClaw Bridge。" };
  }
}
