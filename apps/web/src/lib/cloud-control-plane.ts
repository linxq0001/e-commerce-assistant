import { readCloudflareAccessHeaders } from "./tunnel-auth-headers";

export type DeploymentMode = "local" | "cloud";

export const CONTROL_PLANE_SERVICES = [
  "collection",
  "selection",
  "publishing",
  "store",
  "settlement",
  "maintenance",
  "logistics",
] as const;

export type ControlPlaneServiceSchema = (typeof CONTROL_PLANE_SERVICES)[number];

export interface ControlPlaneServiceEndpoint {
  baseUrl: string;
  token: string;
}

export interface ControlPlaneConfig {
  deploymentMode: DeploymentMode;
  publicAppUrl: string | null;
  accessToken: string | null;
  services: Record<ControlPlaneServiceSchema, ControlPlaneServiceEndpoint>;
  accessHeaders: Record<string, string>;
}

const SERVICE_DESCRIPTORS: Record<
  ControlPlaneServiceSchema,
  { urlEnv: string; tokenEnv: string; defaultUrl: string }
> = {
  collection: {
    urlEnv: "COLLECTION_SERVICE_URL",
    tokenEnv: "COLLECTION_SERVICE_TOKEN",
    defaultUrl: "http://127.0.0.1:4101",
  },
  publishing: {
    urlEnv: "PUBLISHING_SERVICE_URL",
    tokenEnv: "PUBLISHING_SERVICE_TOKEN",
    defaultUrl: "http://127.0.0.1:4102",
  },
  selection: {
    urlEnv: "SELECTION_SERVICE_URL",
    tokenEnv: "SELECTION_SERVICE_TOKEN",
    defaultUrl: "http://127.0.0.1:4103",
  },
  store: {
    urlEnv: "STORE_SERVICE_URL",
    tokenEnv: "STORE_SERVICE_TOKEN",
    defaultUrl: "http://127.0.0.1:4104",
  },
  settlement: {
    urlEnv: "SETTLEMENT_SERVICE_URL",
    tokenEnv: "SETTLEMENT_SERVICE_TOKEN",
    defaultUrl: "http://127.0.0.1:4105",
  },
  maintenance: {
    urlEnv: "MAINTENANCE_SERVICE_URL",
    tokenEnv: "MAINTENANCE_SERVICE_TOKEN",
    defaultUrl: "http://127.0.0.1:4106",
  },
  logistics: {
    urlEnv: "LOGISTICS_SERVICE_URL",
    tokenEnv: "LOGISTICS_SERVICE_TOKEN",
    defaultUrl: "http://127.0.0.1:4107",
  },
};

export interface CloudQueueJob {
  jobId: string;
  kind: string;
  status: "queued" | "running" | "paused_auth" | "completed" | "failed";
  payload: Record<string, unknown>;
  requiredCapabilities: string[];
  claimedBy: string | null;
  claimedAt: string | null;
  checkpoint: Record<string, unknown> | null;
  result: Record<string, unknown> | null;
  errorMessage: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface CloudWorkerNode {
  workerId: string;
  heartbeatAt: string;
  capabilities: string[];
  hostname: string | null;
  serviceName: string | null;
  online: boolean;
}

export interface EnqueueCloudJobInput {
  service: ControlPlaneServiceSchema;
  kind: string;
  payload: Record<string, unknown>;
  requiredCapabilities?: string[];
  jobId?: string;
}

export function isControlPlaneServiceSchema(value: string): value is ControlPlaneServiceSchema {
  return (CONTROL_PLANE_SERVICES as readonly string[]).includes(value);
}

export function readControlPlaneConfig(
  environment: NodeJS.ProcessEnv = process.env,
): ControlPlaneConfig {
  const rawMode = (
    environment.DEPLOYMENT_MODE
    ?? environment.NEXT_PUBLIC_DEPLOYMENT_MODE
    ?? "local"
  ).trim().toLowerCase();
  const deploymentMode: DeploymentMode = rawMode === "cloud" ? "cloud" : "local";

  const services = {} as Record<ControlPlaneServiceSchema, ControlPlaneServiceEndpoint>;
  for (const service of CONTROL_PLANE_SERVICES) {
    const descriptor = SERVICE_DESCRIPTORS[service];
    services[service] = {
      baseUrl: (environment[descriptor.urlEnv]?.trim() || descriptor.defaultUrl).replace(/\/+$/, ""),
      token: environment[descriptor.tokenEnv]?.trim() ?? "",
    };
  }

  return {
    deploymentMode,
    publicAppUrl: normalizeBaseUrl(environment.NEXT_PUBLIC_APP_URL),
    accessToken: environment.CONTROL_PLANE_ACCESS_TOKEN?.trim() || null,
    services,
    accessHeaders: readCloudflareAccessHeaders(environment),
  };
}

export function resolveSheinOAuthCallbackUrl(
  requestOrigin: string,
  environment: NodeJS.ProcessEnv = process.env,
): string {
  const config = readControlPlaneConfig(environment);
  const baseUrl = config.publicAppUrl ?? normalizeBaseUrl(requestOrigin);
  return baseUrl ? `${baseUrl}/stores/openapi/callback` : "/stores/openapi/callback";
}

export function isControlPlaneConfigured(config: ControlPlaneConfig): boolean {
  return CONTROL_PLANE_SERVICES.every((service) => Boolean(config.services[service]?.baseUrl));
}

export async function listCloudQueueJobs(
  service: ControlPlaneServiceSchema,
  options: {
    status?: string;
    limit?: number;
    config?: ControlPlaneConfig;
    fetchImpl?: typeof fetch;
  } = {},
): Promise<CloudQueueJob[]> {
  const config = options.config ?? readControlPlaneConfig();
  const fetchImpl = options.fetchImpl ?? fetch;
  const endpoint = config.services[service];
  const params = new URLSearchParams();
  if (options.status) params.set("status", options.status);
  if (options.limit !== undefined) {
    params.set("limit", String(Math.max(1, Math.min(options.limit, 200))));
  }
  const query = params.toString();
  const response = await fetchImpl(
    `${endpoint.baseUrl}/v1/control-plane/jobs${query ? `?${query}` : ""}`,
    {
      method: "GET",
      headers: buildServiceHeaders(endpoint.token, config.accessHeaders),
      cache: "no-store",
      signal: AbortSignal.timeout(15_000),
    },
  );
  if (!response.ok) {
    throw new Error(`Service control plane query failed (${response.status}): ${await response.text()}`);
  }
  const body = (await response.json()) as { jobs?: CloudQueueJob[] };
  return Array.isArray(body.jobs) ? body.jobs : [];
}

export async function enqueueCloudQueueJob(
  input: EnqueueCloudJobInput,
  options: {
    config?: ControlPlaneConfig;
    fetchImpl?: typeof fetch;
  } = {},
): Promise<CloudQueueJob> {
  const config = options.config ?? readControlPlaneConfig();
  const fetchImpl = options.fetchImpl ?? fetch;
  const endpoint = config.services[input.service];
  const response = await fetchImpl(`${endpoint.baseUrl}/v1/control-plane/jobs`, {
    method: "POST",
    headers: {
      ...buildServiceHeaders(endpoint.token, config.accessHeaders),
      "content-type": "application/json",
    },
    body: JSON.stringify({
      ...(input.jobId?.trim() ? { jobId: input.jobId.trim() } : {}),
      kind: input.kind,
      payload: input.payload,
      requiredCapabilities: input.requiredCapabilities ?? [],
    }),
    cache: "no-store",
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) {
    throw new Error(`Service control plane enqueue failed (${response.status}): ${await response.text()}`);
  }
  const body = (await response.json()) as { job: CloudQueueJob };
  return body.job;
}

export async function resumeCloudPausedJob(
  service: ControlPlaneServiceSchema,
  jobId: string,
  options: {
    config?: ControlPlaneConfig;
    fetchImpl?: typeof fetch;
  } = {},
): Promise<CloudQueueJob | null> {
  const config = options.config ?? readControlPlaneConfig();
  const fetchImpl = options.fetchImpl ?? fetch;
  const endpoint = config.services[service];
  const response = await fetchImpl(
    `${endpoint.baseUrl}/v1/control-plane/jobs/${encodeURIComponent(jobId)}/resume`,
    {
      method: "POST",
      headers: buildServiceHeaders(endpoint.token, config.accessHeaders),
      cache: "no-store",
      signal: AbortSignal.timeout(15_000),
    },
  );
  if (response.status === 404) {
    return null;
  }
  if (!response.ok) {
    throw new Error(`Service control plane resume failed (${response.status}): ${await response.text()}`);
  }
  const body = (await response.json()) as { job?: CloudQueueJob | null };
  return body.job ?? null;
}

export async function listCloudActiveWorkers(
  service: ControlPlaneServiceSchema,
  options: {
    config?: ControlPlaneConfig;
    fetchImpl?: typeof fetch;
  } = {},
): Promise<CloudWorkerNode[]> {
  const config = options.config ?? readControlPlaneConfig();
  const fetchImpl = options.fetchImpl ?? fetch;
  const endpoint = config.services[service];
  const response = await fetchImpl(`${endpoint.baseUrl}/v1/control-plane/health`, {
    method: "GET",
    headers: buildServiceHeaders(endpoint.token, config.accessHeaders),
    cache: "no-store",
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) {
    throw new Error(`Service worker query failed (${response.status}): ${await response.text()}`);
  }
  const body = (await response.json()) as { workers?: CloudWorkerNode[] };
  return Array.isArray(body.workers) ? body.workers : [];
}

function buildServiceHeaders(
  token: string,
  accessHeaders: Record<string, string>,
): Record<string, string> {
  return {
    ...accessHeaders,
    authorization: `Bearer ${token}`,
  };
}

function normalizeBaseUrl(raw: string | undefined): string | null {
  const trimmed = raw?.trim();
  if (!trimmed) return null;
  return trimmed.replace(/\/+$/, "");
}
