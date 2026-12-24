export type ServiceAvailability =
  | { status: "available" }
  | { status: "unavailable"; reason: string };

export interface ServiceConnection {
  baseUrl: string;
  token: string;
}

export interface ServiceConnections {
  collection: ServiceConnection;
  selection?: ServiceConnection;
  publishing: ServiceConnection;
  store?: ServiceConnection;
  settlement?: ServiceConnection;
  maintenance?: ServiceConnection;
  logistics?: ServiceConnection;
}

export interface ServiceStatuses {
  collection: ServiceAvailability;
  selection: ServiceAvailability;
  publishing: ServiceAvailability;
  store: ServiceAvailability;
  settlement: ServiceAvailability;
  maintenance: ServiceAvailability;
  logistics: ServiceAvailability;
}

export async function loadServiceStatuses(
  connections: ServiceConnections,
): Promise<ServiceStatuses> {
  const primary = connections.collection;
  const availability = await probeUnifiedApi(primary);
  return {
    collection: availability,
    selection: availability,
    publishing: availability,
    store: availability,
    settlement: availability,
    maintenance: availability,
    logistics: availability,
  };
}

async function probeUnifiedApi(
  connection: ServiceConnection,
): Promise<ServiceAvailability> {
  try {
    const response = await fetch(
      `${connection.baseUrl.replace(/\/$/, "")}/api/health`,
      {
        headers: connection.token
          ? { authorization: `Bearer ${connection.token}` }
          : {},
        cache: "no-store",
        signal: AbortSignal.timeout(
          process.env.DEPLOYMENT_MODE === "cloud" ? 6_000 : 2_000,
        ),
      },
    );

    if (!response.ok) {
      return {
        status: "unavailable",
        reason: "云端 API 服务拒绝了健康检查，请检查访问令牌。",
      };
    }

    const body = (await response.json()) as {
      service?: unknown;
      status?: unknown;
    };
    if (body.status !== "available") {
      return {
        status: "unavailable",
        reason: "云端 API 返回了无法识别的健康状态。",
      };
    }

    return { status: "available" };
  } catch {
    return {
      status: "unavailable",
      reason: "无法连接云端 API 服务（apps/api），请检查服务是否已启动。",
    };
  }
}
