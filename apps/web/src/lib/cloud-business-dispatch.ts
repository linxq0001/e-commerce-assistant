import {
  isSupabaseControlPlaneConfigured,
  readControlPlaneConfig,
  type ControlPlaneConfig,
} from "./cloud-control-plane";

export function shouldUseCloudQueue(
  config: ControlPlaneConfig = readControlPlaneConfig(),
): boolean {
  return config.deploymentMode === "cloud" && isSupabaseControlPlaneConfigured(config);
}

export function inferCollectionCapabilities(body: {
  urls?: string[];
  listUrl?: string;
}): string[] {
  const candidates = [
    ...(body.listUrl ? [body.listUrl] : []),
    ...(body.urls ?? []),
  ];
  const caps = new Set<string>();
  for (const item of candidates) {
    const lower = item.toLowerCase();
    if (lower.includes("shein")) {
      caps.add("shein");
    } else if (lower.includes("1688")) {
      caps.add("1688");
    }
  }
  return caps.size > 0 ? [...caps] : ["1688"];
}

export function classifyCloudRadarCommand(
  method: string,
  subPath: string,
): { async: true; requiredCapabilities: string[] } | { async: false } {
  if (method.toUpperCase() !== "POST") {
    return { async: false };
  }
  const normalized = subPath.replace(/^\/+|\/+$/g, "").toLowerCase();
  if (normalized === "signals/refresh" || normalized === "watchlist/inspect") {
    return { async: true, requiredCapabilities: ["ziniao"] };
  }
  if (normalized === "niches/dispatch" || normalized === "runs/pull") {
    return { async: true, requiredCapabilities: ["1688", "shein"] };
  }
  if (normalized === "runs/push") {
    return { async: true, requiredCapabilities: ["shein"] };
  }
  return { async: false };
}
