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
  apiBaseUrl: string;
  publicAppUrl: string | null;
  accessToken: string | null;
  services: Record<ControlPlaneServiceSchema, ControlPlaneServiceEndpoint>;
}

const DEFAULT_API_ORIGIN = ["http://", "127.0.0.1", ":4000"].join("");

export interface CloudQueueJob {
  jobId: string;
  kind: string;
  status: "queued" | "running" | "paused_auth" | "completed" | "succeeded" | "failed" | "cancelled";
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
  const apiBaseUrl = (
    environment.API_BASE_URL
    ?? environment.NEXT_PUBLIC_API_BASE_URL
    ?? DEFAULT_API_ORIGIN
  )
    .trim()
    .replace(/\/+$/, "");
  const accessToken = environment.CONTROL_PLANE_ACCESS_TOKEN?.trim() || null;

  const services = {} as Record<ControlPlaneServiceSchema, ControlPlaneServiceEndpoint>;
  for (const service of CONTROL_PLANE_SERVICES) {
    services[service] = {
      baseUrl: apiBaseUrl,
      token: accessToken ?? "",
    };
  }

  return {
    deploymentMode,
    apiBaseUrl,
    publicAppUrl: normalizeBaseUrl(environment.NEXT_PUBLIC_APP_URL),
    accessToken,
    services,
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
  return Boolean(config.apiBaseUrl);
}

export async function listCloudQueueJobs(
  _service: ControlPlaneServiceSchema,
  options: {
    status?: string;
    limit?: number;
    config?: ControlPlaneConfig;
    fetchImpl?: typeof fetch;
  } = {},
): Promise<CloudQueueJob[]> {
  const config = options.config ?? readControlPlaneConfig();
  const fetchImpl = options.fetchImpl ?? fetch;
  const params = new URLSearchParams();
  if (options.status) params.set("status", options.status);
  if (options.limit !== undefined) {
    params.set("limit", String(Math.max(1, Math.min(options.limit, 200))));
  }
  const query = params.toString();
  const response = await fetchImpl(
    `${config.apiBaseUrl}/api/control-plane/jobs${query ? `?${query}` : ""}`,
    {
      method: "GET",
      headers: buildServiceHeaders(config.accessToken ?? ""),
      cache: "no-store",
      signal: AbortSignal.timeout(15_000),
    },
  );
  if (!response.ok) {
    throw new Error(
      `Control plane query failed (${response.status}): ${await response.text()}`,
    );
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
  const capability = input.requiredCapabilities?.[0] ?? "cloud";
  const response = await fetchImpl(`${config.apiBaseUrl}/api/control-plane/jobs`, {
    method: "POST",
    headers: {
      ...buildServiceHeaders(config.accessToken ?? ""),
      "content-type": "application/json",
    },
    body: JSON.stringify({
      type: input.kind,
      capability,
      payload: input.payload,
    }),
    cache: "no-store",
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) {
    throw new Error(
      `Control plane enqueue failed (${response.status}): ${await response.text()}`,
    );
  }
  const body = (await response.json()) as { job: CloudQueueJob };
  return body.job;
}

export async function resumeCloudPausedJob(
  _service: ControlPlaneServiceSchema,
  jobId: string,
  options: {
    config?: ControlPlaneConfig;
    fetchImpl?: typeof fetch;
  } = {},
): Promise<CloudQueueJob | null> {
  const config = options.config ?? readControlPlaneConfig();
  const fetchImpl = options.fetchImpl ?? fetch;
  const response = await fetchImpl(
    `${config.apiBaseUrl}/api/control-plane/jobs/${encodeURIComponent(jobId)}/resume`,
    {
      method: "POST",
      headers: {
        ...buildServiceHeaders(config.accessToken ?? ""),
        "content-type": "application/json",
      },
      body: JSON.stringify({}),
      cache: "no-store",
      signal: AbortSignal.timeout(15_000),
    },
  );
  if (response.status === 404) {
    return null;
  }
  if (!response.ok) {
    throw new Error(
      `Control plane resume failed (${response.status}): ${await response.text()}`,
    );
  }
  const body = (await response.json()) as { job?: CloudQueueJob | null };
  return body.job ?? null;
}

export async function listCloudActiveWorkers(
  _service: ControlPlaneServiceSchema,
  options: {
    config?: ControlPlaneConfig;
    fetchImpl?: typeof fetch;
  } = {},
): Promise<CloudWorkerNode[]> {
  const config = options.config ?? readControlPlaneConfig();
  const fetchImpl = options.fetchImpl ?? fetch;
  const response = await fetchImpl(`${config.apiBaseUrl}/api/control-plane/health`, {
    method: "GET",
    headers: buildServiceHeaders(config.accessToken ?? ""),
    cache: "no-store",
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) {
    throw new Error(
      `Control plane worker query failed (${response.status}): ${await response.text()}`,
    );
  }
  const body = (await response.json()) as { workers?: CloudWorkerNode[] };
  return Array.isArray(body.workers) ? body.workers : [];
}

function buildServiceHeaders(token: string): Record<string, string> {
  return token ? { authorization: `Bearer ${token}` } : {};
}

function normalizeBaseUrl(raw: string | undefined): string | null {
  const trimmed = raw?.trim();
  if (!trimmed) return null;
  return trimmed.replace(/\/+$/, "");
}
