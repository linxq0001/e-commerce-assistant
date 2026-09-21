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
}

export interface ServiceStatuses {
  collection: ServiceAvailability;
  selection: ServiceAvailability;
  publishing: ServiceAvailability;
}

export async function loadServiceStatuses(
  connections: ServiceConnections,
): Promise<ServiceStatuses> {
  const [collection, selection, publishing] = await Promise.all([
    probeService(
      connections.collection,
      "collection-service",
      "采集服务",
    ),
    probeService(
      connections.selection ?? {
        baseUrl: "http://127.0.0.1:4103",
        token: "",
      },
      "selection-service",
      "选品服务",
    ),
    probeService(
      connections.publishing,
      "publishing-service",
      "发布服务",
    ),
  ]);

  return { collection, selection, publishing };
}

async function probeService(
  connection: ServiceConnection,
  expectedService: string,
  label: string,
): Promise<ServiceAvailability> {
  try {
    const response = await fetch(
      `${connection.baseUrl.replace(/\/$/, "")}/v1/health`,
      {
        headers: { authorization: `Bearer ${connection.token}` },
        cache: "no-store",
        signal: AbortSignal.timeout(1_500),
      },
    );

    if (!response.ok) {
      return {
        status: "unavailable",
        reason: `${label}拒绝了健康检查，请检查服务令牌。`,
      };
    }

    const body = (await response.json()) as {
      service?: unknown;
      status?: unknown;
    };
    if (body.service !== expectedService || body.status !== "available") {
      return {
        status: "unavailable",
        reason: `${label}返回了无法识别的健康状态。`,
      };
    }

    return { status: "available" };
  } catch {
    return {
      status: "unavailable",
      reason: `无法连接${label}，请检查服务是否已启动。`,
    };
  }
}
