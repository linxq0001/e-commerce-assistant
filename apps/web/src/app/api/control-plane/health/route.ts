import { NextResponse } from "next/server";
import {
  isControlPlaneConfigured,
  listCloudActiveWorkers,
  readControlPlaneConfig,
  resolveSheinOAuthCallbackUrl,
  type ControlPlaneServiceSchema,
} from "@/lib/cloud-control-plane";

const LOCAL_WORKER_SERVICES: readonly ControlPlaneServiceSchema[] = [
  "store",
  "collection",
  "selection",
  "publishing",
  "logistics",
];

export async function GET(request: Request) {
  const config = readControlPlaneConfig();
  const origin = new URL(request.url).origin;
  const controlPlaneConfigured = isControlPlaneConfigured(config);

  const workers: Record<string, { online: number; total: number; error?: string }> = {};
  if (controlPlaneConfigured) {
    await Promise.all(
      LOCAL_WORKER_SERVICES.map(async (service) => {
        try {
          const nodes = await listCloudActiveWorkers(service, { config });
          workers[service] = {
            online: nodes.filter((node) => node.online).length,
            total: nodes.length,
          };
        } catch (error) {
          workers[service] = {
            online: 0,
            total: 0,
            error: error instanceof Error ? error.message : String(error),
          };
        }
      }),
    );
  }

  return NextResponse.json({
    deploymentMode: config.deploymentMode,
    controlPlaneConfigured,
    sheinOAuthCallbackUrl: resolveSheinOAuthCallbackUrl(origin),
    authProtected: Boolean(config.accessToken),
    workers,
  });
}
