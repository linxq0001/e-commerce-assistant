import "server-only";

export function maintenanceServiceConnection() {
  return {
    baseUrl: (process.env.MAINTENANCE_SERVICE_URL ?? "http://127.0.0.1:4106").replace(/\/$/, ""),
    token: process.env.MAINTENANCE_SERVICE_TOKEN ?? "",
  };
}

export function maintenanceServiceFetch(path: string, init?: RequestInit) {
  const connection = maintenanceServiceConnection();
  return fetch(`${connection.baseUrl}${path}`, {
    ...init,
    headers: {
      authorization: `Bearer ${connection.token}`,
      ...init?.headers,
    },
    cache: "no-store",
  });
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
