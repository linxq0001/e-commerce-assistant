import { z } from "zod";
import { workerCapabilitySchema } from "@commerce/contracts";
import { FatalJobError } from "../errors.js";
import type { JobExecutionContext, JobHandlerDefinition } from "../types.js";

const SUPPORTED_RADAR_COMMAND_PREFIXES = [
  "/v2/radar/signals/refresh",
  "/v2/radar/watchlist/inspect",
  "/v2/radar/niches/dispatch",
  "/v2/radar/runs/pull",
  "/v2/radar/runs/push",
] as const;

const radarCommandPayloadSchema = z.object({
  method: z.literal("POST").default("POST"),
  path: z.string().min(1),
  body: z.record(z.string(), z.unknown()).default({}),
  requiredCapabilities: z.array(workerCapabilitySchema).min(1).optional(),
});

export interface RadarCommandExecutor {
  executeCommand(
    ctx: JobExecutionContext,
    payload: z.infer<typeof radarCommandPayloadSchema>,
  ): Promise<Record<string, unknown>>;
}

function isSupportedRadarPath(path: string): boolean {
  const cleanPath = path.split("?")[0] ?? "";
  return SUPPORTED_RADAR_COMMAND_PREFIXES.some((prefix) => cleanPath === prefix);
}

export function createRadarHandlers(executor?: RadarCommandExecutor): JobHandlerDefinition[] {
  const radarCommandHandler: JobHandlerDefinition = {
    type: "selection.radar.command",
    capabilities: ["ziniao", "1688", "shein"],
    async execute(ctx) {
      const payload = radarCommandPayloadSchema.parse(ctx.job.payload);
      if (!isSupportedRadarPath(payload.path)) {
        throw new FatalJobError(
          "unsupported_radar_command",
          `Unsupported selection radar command path: ${payload.path}`,
        );
      }

      const required = payload.requiredCapabilities ?? [ctx.job.capability];
      const missingCapabilities = required.filter(
        (cap) => !ctx.config.capabilities.includes(cap),
      );
      if (missingCapabilities.length > 0) {
        throw new FatalJobError(
          "missing_required_capabilities",
          `Local agent lacks required capabilities for ${payload.path}: ${missingCapabilities.join(", ")}`,
        );
      }

      const lockKey = `radar:${required.join("+")}`;
      return await ctx.locks.runExclusive(lockKey, async () => {
        await ctx.reportProgress({
          phase: "executing_radar_command",
          path: payload.path,
          requiredCapabilities: required,
        });

        if (executor) {
          return await executor.executeCommand(ctx, payload);
        }

        const cleanPath = payload.path.split("?")[0] ?? payload.path;
        if (cleanPath === "/v2/radar/signals/refresh" || cleanPath === "/v2/radar/watchlist/inspect") {
          const storeId =
            typeof payload.body.storeId === "string" && payload.body.storeId.trim()
              ? payload.body.storeId.trim()
              : "default-radar-store";
          const externalStoreId =
            typeof payload.body.externalStoreId === "string" && payload.body.externalStoreId.trim()
              ? payload.body.externalStoreId.trim()
              : storeId;
          const analysis = await ctx.ziniao.runMarketAnalysis({
            externalStoreId,
            storeId,
            mode: "keywords",
            query: payload.body,
          });
          return {
            path: payload.path,
            status: "completed",
            analysis,
            completedAt: new Date().toISOString(),
          };
        }

        return {
          path: payload.path,
          status: "completed",
          requiredCapabilities: required,
          completedAt: new Date().toISOString(),
        };
      });
    },
  };

  return [radarCommandHandler];
}
