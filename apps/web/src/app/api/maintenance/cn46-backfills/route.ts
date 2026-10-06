import {
  maintenanceProxy,
  maintenanceServiceFetch,
  maintenanceServiceUnavailable,
} from "@/lib/maintenance-service-client";

export async function POST(request: Request) {
  try {
    const body = await request.text();
    const key = request.headers.get("idempotency-key") ?? crypto.randomUUID();
    return maintenanceProxy(await maintenanceServiceFetch("/v1/cn46-backfills", {
      method: "POST",
      headers: { "content-type": "application/json", "idempotency-key": key },
      body,
    }));
  } catch {
    return maintenanceServiceUnavailable();
  }
}
