import { z } from "zod";
import { publicationSteps, type PublicationStep } from "@commerce/contracts";
import { PausedAuthError } from "../errors.js";
import type { JobExecutionContext, JobHandlerDefinition } from "../types.js";

const publishingBatchPayloadSchema = z.object({
  idempotencyKey: z.string().min(1),
  body: z.record(z.string(), z.unknown()).default({}),
  requiredCapabilities: z.array(z.string()).optional(),
});

export interface PublishingStepExecutor {
  runStep(input: {
    ctx: JobExecutionContext;
    step: PublicationStep;
    storeId: string;
    idempotencyKey: string;
    body: Record<string, unknown>;
    completedSteps: readonly PublicationStep[];
  }): Promise<Record<string, unknown> | void>;
}

function readCompletedStepsFromCheckpoint(
  checkpointMetadata: Record<string, unknown> | undefined,
): PublicationStep[] {
  const raw = checkpointMetadata?.completedSteps;
  if (!Array.isArray(raw)) return [];
  const allowed = new Set<string>(publicationSteps);
  return raw.filter((item): item is PublicationStep => typeof item === "string" && allowed.has(item));
}

function resolveTargetStoreId(body: Record<string, unknown>): string {
  if (typeof body.storeId === "string" && body.storeId.trim()) {
    return body.storeId.trim();
  }
  if (Array.isArray(body.storeIds) && typeof body.storeIds[0] === "string" && body.storeIds[0].trim()) {
    return body.storeIds[0].trim();
  }
  return "default-ziniao-store";
}

export function createPublishingHandlers(
  stepExecutor?: PublishingStepExecutor,
): JobHandlerDefinition[] {
  const batchPublishHandler: JobHandlerDefinition = {
    type: "publishing.batch.publish",
    capabilities: ["ziniao"],
    async execute(ctx) {
      const payload = publishingBatchPayloadSchema.parse(ctx.job.payload);
      const storeId = resolveTargetStoreId(payload.body);

      return await ctx.locks.runExclusive(`store:ziniao:${storeId}`, async () => {
        const completedSteps = readCompletedStepsFromCheckpoint(ctx.job.checkpoint?.metadata);
        const completedSet = new Set<PublicationStep>(completedSteps);
        const stepOutputs: Record<string, unknown> = {};

        for (let index = 0; index < publicationSteps.length; index += 1) {
          const step = publicationSteps[index]!;
          if (completedSet.has(step)) {
            continue;
          }

          await ctx.reportProgress({
            phase: "publishing_step",
            step,
            stepIndex: index + 1,
            totalSteps: publicationSteps.length,
            storeId,
            completedSteps: Array.from(completedSet),
          });

          try {
            if (stepExecutor) {
              const output = await stepExecutor.runStep({
                ctx,
                step,
                storeId,
                idempotencyKey: payload.idempotencyKey,
                body: payload.body,
                completedSteps: Array.from(completedSet),
              });
              if (output) {
                stepOutputs[step] = output;
              }
            } else if (step === "editor_binding") {
              const connection = await ctx.ziniao.verifyStoreConnection({
                externalStoreId: storeId,
                storeId,
              });
              if (!connection.connected) {
                throw new PausedAuthError({
                  reason: `Store ${storeId} requires manual login before publishing`,
                  code: connection.detailCode ?? "publishing_store_login_required",
                  metadata: {
                    storeId,
                    failedStep: step,
                    completedSteps: Array.from(completedSet),
                  },
                });
              }
              stepOutputs[step] = { connected: true };
            } else {
              stepOutputs[step] = { status: "completed" };
            }
          } catch (error) {
            if (error instanceof PausedAuthError) {
              throw new PausedAuthError({
                reason: error.reason,
                code: error.code,
                ...(error.challenge ? { challenge: error.challenge } : {}),
                ...(error.recoveryUrl ? { recoveryUrl: error.recoveryUrl } : {}),
                ...(error.screenshotBytes ? { screenshotBytes: error.screenshotBytes } : {}),
                screenshotMimeType: error.screenshotMimeType,
                screenshotFilename: error.screenshotFilename,
                metadata: {
                  ...(error.metadata ?? {}),
                  storeId,
                  pausedStep: step,
                  completedSteps: Array.from(completedSet),
                },
              });
            }
            throw error;
          }

          completedSet.add(step);
        }

        return {
          idempotencyKey: payload.idempotencyKey,
          storeId,
          status: "succeeded",
          completedSteps: Array.from(completedSet),
          stepOutputs,
          completedAt: new Date().toISOString(),
        };
      });
    },
  };

  return [batchPublishHandler];
}
