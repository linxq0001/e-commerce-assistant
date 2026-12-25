import { hostname, homedir } from "node:os";
import { resolve } from "node:path";
import { workerCapabilities, type WorkerCapability } from "@commerce/contracts";

export interface LocalAgentConfig {
  apiBaseUrl: string;
  internalApiToken: string;
  workerId: string;
  capabilities: WorkerCapability[];
  profileDir: string;
  ziniaoBin: string;
  pollIntervalMs: number;
  heartbeatIntervalMs: number;
  leaseSeconds: number;
  leaseRenewIntervalMs: number;
  maxConcurrency: number;
  headless: boolean;
}

const DEFAULT_LOCAL_CAPABILITIES: readonly WorkerCapability[] = [
  "1688",
  "aliexpress",
  "shein",
  "ziniao",
  "cloak",
  "shopmell",
];

function parsePositiveInt(
  raw: string | undefined,
  fallback: number,
  min: number,
  max: number,
): number {
  if (!raw || !raw.trim()) return fallback;
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed < min || parsed > max) {
    return fallback;
  }
  return parsed;
}

export function parseCapabilities(raw: string | undefined): WorkerCapability[] {
  if (!raw || !raw.trim()) {
    return [...DEFAULT_LOCAL_CAPABILITIES];
  }
  const allowed = new Set<string>(workerCapabilities);
  const parsed = raw
    .split(",")
    .map((item) => item.trim())
    .filter((item): item is WorkerCapability => allowed.has(item));

  if (parsed.length === 0) {
    throw new Error(
      `ENABLED_CAPABILITIES must include at least one valid capability (${workerCapabilities.join(", ")}).`,
    );
  }
  return Array.from(new Set(parsed));
}

export function loadLocalAgentConfig(
  env: Record<string, string | undefined> = process.env,
): LocalAgentConfig {
  const rawBaseUrl = (env.API_BASE_URL ?? "").trim().replace(/\/+$/, "");
  if (!rawBaseUrl) {
    throw new Error("API_BASE_URL is required (e.g. your cloud apps/api origin).");
  }
  let parsedUrl: URL;
  try {
    parsedUrl = new URL(rawBaseUrl);
  } catch {
    throw new Error(`Invalid API_BASE_URL: ${rawBaseUrl}`);
  }
  if (parsedUrl.protocol !== "http:" && parsedUrl.protocol !== "https:") {
    throw new Error(`Unsupported protocol in API_BASE_URL: ${parsedUrl.protocol}`);
  }

  const internalApiToken = (env.INTERNAL_API_TOKEN ?? "").trim();
  if (!internalApiToken) {
    throw new Error(
      "INTERNAL_API_TOKEN is required to authenticate with apps/api worker endpoints.",
    );
  }

  const workerId = (env.WORKER_ID ?? `mac-agent-${hostname()}`).trim();
  const capabilities = parseCapabilities(env.ENABLED_CAPABILITIES);
  const profileDir = resolve(
    env.PROFILE_DIR?.trim() || resolve(homedir(), ".eca-local-agent/profiles"),
  );
  const ziniaoBin = (env.ZINIAO_BIN ?? "ziniao").trim();
  const leaseSeconds = parsePositiveInt(env.JOB_LEASE_SECONDS, 120, 15, 3600);

  return {
    apiBaseUrl: rawBaseUrl,
    internalApiToken,
    workerId,
    capabilities,
    profileDir,
    ziniaoBin,
    pollIntervalMs: parsePositiveInt(env.POLL_INTERVAL_MS, 2_000, 200, 60_000),
    heartbeatIntervalMs: parsePositiveInt(env.HEARTBEAT_INTERVAL_MS, 15_000, 1_000, 300_000),
    leaseSeconds,
    leaseRenewIntervalMs: Math.max(5_000, Math.floor((leaseSeconds * 1000) / 3)),
    maxConcurrency: parsePositiveInt(env.MAX_CONCURRENCY, 2, 1, 8),
    headless: env.LOCAL_AGENT_HEADLESS !== "false",
  };
}
