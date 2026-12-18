import "server-only";
import { readServiceConnection, serviceFetch } from "@/lib/service-client";
import type { BackfillTask } from "@/components/cn46-backfill-console";

const maintenanceService = {
  urlEnv: "MAINTENANCE_SERVICE_URL",
  tokenEnv: "MAINTENANCE_SERVICE_TOKEN",
  defaultUrl: "http://127.0.0.1:4106",
} as const;

export function maintenanceServiceConnection() {
  return readServiceConnection(maintenanceService);
}

export function maintenanceServiceFetch(path: string, init?: RequestInit) {
  return serviceFetch(maintenanceService, path, init);
}

export async function loadLatestCn46BackfillTask(): Promise<{
  available: boolean;
  task: BackfillTask | null;
}> {
  try {
    const response = await maintenanceServiceFetch("/v1/cn46-backfills?limit=1");
    if (!response.ok) return { available: false, task: null };
    const body = await response.json() as { items?: BackfillTask[] };
    return { available: true, task: body.items?.[0] ?? null };
  } catch {
    return { available: false, task: null };
  }
}

export async function maintenanceProxy(response: Response): Promise<Response> {
  return new Response(await response.arrayBuffer(), {
    status: response.status,
    headers: { "content-type": response.headers.get("content-type") ?? "application/json" },
  });
}

export function maintenanceServiceUnavailable(): Response {
  return Response.json(
    { code: "maintenance_service_unavailable", detail: "平台商品维护服务当前不可用。" },
    { status: 503 },
  );
}
