import { readCloudflareAccessHeaders } from "./tunnel-auth-headers";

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

const defaultServiceSpecs = [
  { key: "collection", expectedService: "collection-service", label: "采集服务", defaultUrl: "http://127.0.0.1:4101" },
  { key: "selection", expectedService: "selection-service", label: "选品服务", defaultUrl: "http://127.0.0.1:4103" },
  { key: "publishing", expectedService: "publishing-service", label: "发布服务", defaultUrl: "http://127.0.0.1:4102" },
  { key: "store", expectedService: "store-service", label: "店铺服务", defaultUrl: "http://127.0.0.1:4104" },
  { key: "settlement", expectedService: "settlement-service", label: "结算服务", defaultUrl: "http://127.0.0.1:4105" },
  { key: "maintenance", expectedService: "maintenance-service", label: "平台商品维护服务", defaultUrl: "http://127.0.0.1:4106" },
  { key: "logistics", expectedService: "logistics-service", label: "采购物流服务", defaultUrl: "http://127.0.0.1:4107" },
] as const;

export async function loadServiceStatuses(
  connections: ServiceConnections,
): Promise<ServiceStatuses> {
  const results = await Promise.all(
    defaultServiceSpecs.map((spec) =>
      probeService(
        connections[spec.key] ?? { baseUrl: spec.defaultUrl, token: "" },
        spec.expectedService,
        spec.label,
      ),
    ),
  );

  return {
    collection: results[0]!,
    selection: results[1]!,
    publishing: results[2]!,
    store: results[3]!,
    settlement: results[4]!,
    maintenance: results[5]!,
    logistics: results[6]!,
  };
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
        headers: {
          ...readCloudflareAccessHeaders(),
          authorization: `Bearer ${connection.token}`,
        },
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
