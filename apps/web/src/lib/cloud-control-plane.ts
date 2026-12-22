import { randomUUID } from "node:crypto";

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

export interface ControlPlaneConfig {
  deploymentMode: DeploymentMode;
  publicAppUrl: string | null;
  supabaseUrl: string | null;
  supabaseServiceRoleKey: string | null;
  accessToken: string | null;
}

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

  return {
    deploymentMode,
    publicAppUrl: normalizeBaseUrl(environment.NEXT_PUBLIC_APP_URL),
    supabaseUrl: normalizeBaseUrl(environment.NEXT_PUBLIC_SUPABASE_URL),
    supabaseServiceRoleKey: environment.SUPABASE_SERVICE_ROLE_KEY?.trim() || null,
    accessToken: environment.CONTROL_PLANE_ACCESS_TOKEN?.trim() || null,
  };
}

export function resolveSheinOAuthCallbackUrl(
  requestOrigin: string,
  environment: NodeJS.ProcessEnv = process.env,
): string {
  const config = readControlPlaneConfig(environment);
  const baseUrl = config.publicAppUrl ?? normalizeBaseUrl(requestOrigin);
  return baseUrl ? `${baseUrl}/stores/shein-callback` : "/stores/shein-callback";
}

export function isSupabaseControlPlaneConfigured(config: ControlPlaneConfig): boolean {
  return Boolean(config.supabaseUrl && config.supabaseServiceRoleKey);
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
  const { supabaseUrl, supabaseServiceRoleKey } = requireSupabaseConfig(config);
  const fetchImpl = options.fetchImpl ?? fetch;

  const limit = Math.max(1, Math.min(options.limit ?? 50, 200));
  const params = new URLSearchParams({
    select:
      "job_id,kind,status,payload_json,required_capabilities_json,claimed_by,claimed_at,checkpoint_json,result_json,error_message,created_at,updated_at",
    order: "created_at.desc",
    limit: String(limit),
  });
  if (options.status) {
    params.set("status", `eq.${options.status}`);
  }

  const response = await fetchImpl(`${supabaseUrl}/rest/v1/persisted_jobs?${params.toString()}`, {
    method: "GET",
    headers: buildSupabaseHeaders(supabaseServiceRoleKey, service, "read"),
    cache: "no-store",
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) {
    throw new Error(`Supabase queue query failed (${response.status}): ${await response.text()}`);
  }
  const rows = (await response.json()) as SupabasePersistedJobRow[];
  return rows.map(mapSupabaseJobRow);
}

export async function enqueueCloudQueueJob(
  input: EnqueueCloudJobInput,
  options: {
    config?: ControlPlaneConfig;
    fetchImpl?: typeof fetch;
    now?: Date;
  } = {},
): Promise<CloudQueueJob> {
  const config = options.config ?? readControlPlaneConfig();
  const { supabaseUrl, supabaseServiceRoleKey } = requireSupabaseConfig(config);
  const fetchImpl = options.fetchImpl ?? fetch;
  const now = (options.now ?? new Date()).toISOString();
  const jobId = input.jobId?.trim() || randomUUID();
  const requiredCapabilities = normalizeCapabilityList(input.requiredCapabilities);

  const row = {
    job_id: jobId,
    kind: input.kind,
    status: "queued",
    payload_json: JSON.stringify(input.payload),
    required_capabilities_json: JSON.stringify(requiredCapabilities),
    claimed_by: null,
    claimed_at: null,
    checkpoint_json: null,
    result_json: null,
    error_message: null,
    created_at: now,
    updated_at: now,
  };

  const response = await fetchImpl(`${supabaseUrl}/rest/v1/persisted_jobs`, {
    method: "POST",
    headers: {
      ...buildSupabaseHeaders(supabaseServiceRoleKey, input.service, "write"),
      prefer: "return=representation",
    },
    body: JSON.stringify(row),
    cache: "no-store",
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) {
    throw new Error(`Supabase queue enqueue failed (${response.status}): ${await response.text()}`);
  }
  const inserted = (await response.json()) as SupabasePersistedJobRow[];
  return inserted[0] ? mapSupabaseJobRow(inserted[0]) : mapSupabaseJobRow(row);
}

export async function resumeCloudPausedJob(
  service: ControlPlaneServiceSchema,
  jobId: string,
  options: {
    config?: ControlPlaneConfig;
    fetchImpl?: typeof fetch;
    now?: Date;
  } = {},
): Promise<CloudQueueJob | null> {
  const config = options.config ?? readControlPlaneConfig();
  const { supabaseUrl, supabaseServiceRoleKey } = requireSupabaseConfig(config);
  const fetchImpl = options.fetchImpl ?? fetch;
  const now = (options.now ?? new Date()).toISOString();

  const params = new URLSearchParams({
    job_id: `eq.${jobId}`,
    status: "eq.paused_auth",
  });
  const response = await fetchImpl(`${supabaseUrl}/rest/v1/persisted_jobs?${params.toString()}`, {
    method: "PATCH",
    headers: {
      ...buildSupabaseHeaders(supabaseServiceRoleKey, service, "write"),
      prefer: "return=representation",
    },
    body: JSON.stringify({
      status: "queued",
      claimed_by: null,
      claimed_at: null,
      error_message: null,
      updated_at: now,
    }),
    cache: "no-store",
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) {
    throw new Error(`Supabase queue resume failed (${response.status}): ${await response.text()}`);
  }
  const updated = (await response.json()) as SupabasePersistedJobRow[];
  return updated[0] ? mapSupabaseJobRow(updated[0]) : null;
}

export async function listCloudActiveWorkers(
  service: ControlPlaneServiceSchema,
  options: {
    maxAgeMs?: number;
    config?: ControlPlaneConfig;
    fetchImpl?: typeof fetch;
    now?: Date;
  } = {},
): Promise<CloudWorkerNode[]> {
  const config = options.config ?? readControlPlaneConfig();
  const { supabaseUrl, supabaseServiceRoleKey } = requireSupabaseConfig(config);
  const fetchImpl = options.fetchImpl ?? fetch;
  const maxAgeMs = options.maxAgeMs ?? 15_000;
  const nowMs = (options.now ?? new Date()).getTime();

  const params = new URLSearchParams({
    select: "worker_id,heartbeat_at,capabilities_json,hostname,service_name",
    order: "worker_id.asc",
  });
  const response = await fetchImpl(`${supabaseUrl}/rest/v1/worker_state?${params.toString()}`, {
    method: "GET",
    headers: buildSupabaseHeaders(supabaseServiceRoleKey, service, "read"),
    cache: "no-store",
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) {
    throw new Error(`Supabase worker query failed (${response.status}): ${await response.text()}`);
  }
  const rows = (await response.json()) as Array<{
    worker_id: string;
    heartbeat_at: string;
    capabilities_json?: string | null;
    hostname?: string | null;
    service_name?: string | null;
  }>;

  return rows.map((row) => {
    const parsedHeartbeat = Date.parse(row.heartbeat_at);
    const online = Number.isFinite(parsedHeartbeat) && nowMs - parsedHeartbeat <= maxAgeMs;
    return {
      workerId: row.worker_id,
      heartbeatAt: row.heartbeat_at,
      capabilities: parseJsonStringArray(row.capabilities_json),
      hostname: row.hostname ?? null,
      serviceName: row.service_name ?? null,
      online,
    };
  });
}

interface SupabasePersistedJobRow {
  job_id: string;
  kind: string;
  status: string;
  payload_json: string;
  required_capabilities_json?: string | null;
  claimed_by?: string | null;
  claimed_at?: string | null;
  checkpoint_json?: string | null;
  result_json?: string | null;
  error_message?: string | null;
  created_at: string;
  updated_at: string;
}

function mapSupabaseJobRow(row: SupabasePersistedJobRow): CloudQueueJob {
  return {
    jobId: row.job_id,
    kind: row.kind,
    status: row.status as CloudQueueJob["status"],
    payload: parseJsonObject(row.payload_json) ?? {},
    requiredCapabilities: parseJsonStringArray(row.required_capabilities_json),
    claimedBy: row.claimed_by ?? null,
    claimedAt: row.claimed_at ?? null,
    checkpoint: parseJsonObject(row.checkpoint_json),
    result: parseJsonObject(row.result_json),
    errorMessage: row.error_message ?? null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function buildSupabaseHeaders(
  serviceRoleKey: string,
  schema: ControlPlaneServiceSchema,
  direction: "read" | "write",
): Record<string, string> {
  return {
    apikey: serviceRoleKey,
    authorization: `Bearer ${serviceRoleKey}`,
    "content-type": "application/json",
    ...(direction === "read"
      ? { "accept-profile": schema }
      : { "content-profile": schema, "accept-profile": schema }),
  };
}

function requireSupabaseConfig(config: ControlPlaneConfig): {
  supabaseUrl: string;
  supabaseServiceRoleKey: string;
} {
  if (!config.supabaseUrl || !config.supabaseServiceRoleKey) {
    throw new Error(
      "Supabase control plane is not configured: set NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY.",
    );
  }
  return {
    supabaseUrl: config.supabaseUrl,
    supabaseServiceRoleKey: config.supabaseServiceRoleKey,
  };
}

function normalizeBaseUrl(raw: string | undefined): string | null {
  const trimmed = raw?.trim();
  if (!trimmed) return null;
  return trimmed.replace(/\/+$/, "");
}

function normalizeCapabilityList(raw: readonly string[] | undefined): string[] {
  if (!raw) return [];
  const seen = new Set<string>();
  const normalized: string[] = [];
  for (const item of raw) {
    const token = item.trim().toLowerCase();
    if (!token || seen.has(token)) continue;
    seen.add(token);
    normalized.push(token);
  }
  return normalized;
}

function parseJsonStringArray(raw: string | null | undefined): string[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? normalizeCapabilityList(parsed.map(String)) : [];
  } catch {
    return [];
  }
}

function parseJsonObject(raw: string | null | undefined): Record<string, unknown> | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}
