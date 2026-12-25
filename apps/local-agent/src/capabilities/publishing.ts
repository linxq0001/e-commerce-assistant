import { z } from "zod";
import { publicationSteps, type PublicationStep } from "@commerce/contracts";
import { FatalJobError, PausedAuthError } from "../errors.js";
import type {
  JobExecutionContext,
  JobHandlerDefinition,
  PublishingAttemptContext,
} from "../types.js";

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
    attempt?: PublishingAttemptContext;
  }): Promise<Record<string, unknown> | void>;
}

function readCompletedStepsFromCheckpoint(
  rawSteps: unknown,
): PublicationStep[] {
  if (!Array.isArray(rawSteps)) return [];
  const allowed = new Set<string>(publicationSteps);
  return rawSteps.filter((item): item is PublicationStep => typeof item === "string" && allowed.has(item));
}

function readStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === "string" && item.length > 0);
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

function shouldRunStepForMode(submissionMode: string, step: PublicationStep): boolean {
  if (submissionMode === "manual") {
    return step !== "automatic_submission" && step !== "status_sync";
  }
  return step !== "manual_review";
}

function extractStepBinding(output: Record<string, unknown> | void) {
  const raw = output?.binding;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const b = raw as Record<string, unknown>;
  if (
    typeof b.externalStoreId === "string"
    && typeof b.platformStoreId === "string"
    && typeof b.targetId === "string"
    && typeof b.revisionId === "string"
  ) {
    return {
      externalStoreId: b.externalStoreId,
      platformStoreId: b.platformStoreId,
      targetId: b.targetId,
      revisionId: b.revisionId,
      productCode: typeof b.productCode === "string" ? b.productCode : "",
    };
  }
  return undefined;
}

async function runSingleAttemptSteps(input: {
  ctx: JobExecutionContext;
  attempt: PublishingAttemptContext;
  idempotencyKey: string;
  body: Record<string, unknown>;
  stepExecutor?: PublishingStepExecutor;
  initialCompletedSteps: readonly PublicationStep[];
  preparedBatchId: string | undefined;
  preparedAttemptIds: readonly string[];
  completedAttemptIds: readonly string[];
}): Promise<Record<string, unknown>> {
  const { ctx, attempt, stepExecutor } = input;
  const completedSet = new Set<PublicationStep>([
    ...readCompletedStepsFromCheckpoint(attempt.completedSteps),
    ...input.initialCompletedSteps,
  ]);
  const stepOutputs: Record<string, unknown> = {};
  const lockKey = `store:ziniao:${attempt.externalStoreId ?? attempt.storeId}`;

  return await ctx.locks.runExclusive(lockKey, async () => {
    for (let index = 0; index < publicationSteps.length; index += 1) {
      const step = publicationSteps[index]!;
      if (!shouldRunStepForMode(attempt.submissionMode, step)) {
        continue;
      }
      if (completedSet.has(step)) {
        continue;
      }

      await ctx.reportProgress({
        phase: "publishing_step",
        attemptId: attempt.attemptId,
        step,
        stepIndex: index + 1,
        totalSteps: publicationSteps.length,
        storeId: attempt.storeId,
        completedSteps: Array.from(completedSet),
      });

      try {
        let output: Record<string, unknown> | void;
        if (stepExecutor) {
          output = await stepExecutor.runStep({
            ctx,
            step,
            storeId: attempt.storeId,
            idempotencyKey: input.idempotencyKey,
            body: input.body,
            completedSteps: Array.from(completedSet),
            attempt,
          });
        } else if (step === "editor_binding") {
          const externalStoreId = attempt.externalStoreId ?? attempt.storeId;
          const connection = await ctx.ziniao.verifyStoreConnection({
            externalStoreId,
            storeId: attempt.storeId,
          });
          if (!connection.connected) {
            throw new PausedAuthError({
              reason: `Store ${attempt.storeId} requires manual login before publishing`,
              code: connection.detailCode ?? "publishing_store_login_required",
              metadata: { storeId: attempt.storeId, failedStep: step },
            });
          }
          output = {
            status: "succeeded",
            binding: {
              externalStoreId,
              platformStoreId: attempt.platformStoreId,
              targetId: connection.cdpUrl ?? `ziniao:${externalStoreId}`,
              revisionId: attempt.revisionId,
              productCode: attempt.productCode,
            },
          };
        } else {
          output = { status: "succeeded" };
        }

        if (output) {
          stepOutputs[step] = output;
        }

        const reportedStatus =
          output?.status === "published"
          || output?.status === "platform_processing"
          || output?.status === "rejected"
            ? output.status
            : step === "status_sync"
              ? "published"
              : step === "automatic_submission"
                ? "platform_processing"
                : "succeeded";
        const binding = extractStepBinding(output);
        const platformProductId =
          typeof output?.platformProductId === "string"
            ? output.platformProductId
            : undefined;

        if (ctx.workerApi.reportPublishingStepResult) {
          await ctx.workerApi.reportPublishingStepResult(attempt.attemptId, {
            step,
            status: reportedStatus,
            ...(platformProductId ? { platformProductId } : {}),
            ...(binding ? { binding } : {}),
            ...(output ? { evidence: output } : {}),
          });
        }
        completedSet.add(step);
      } catch (error) {
        if (error instanceof PausedAuthError) {
          if (ctx.workerApi.reportPublishingStepResult) {
            await ctx.workerApi.reportPublishingStepResult(attempt.attemptId, {
              step,
              status: "paused_auth",
              reason: error.reason,
            }).catch(() => undefined);
          }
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
              storeId: attempt.storeId,
              ...(input.preparedBatchId ? { batchId: input.preparedBatchId } : {}),
              preparedAttemptIds: [...input.preparedAttemptIds],
              completedAttemptIds: [...input.completedAttemptIds],
              pausedAttemptId: attempt.attemptId,
              pausedStep: step,
              completedSteps: Array.from(completedSet),
            },
          });
        }
        if (ctx.workerApi.reportPublishingStepResult) {
          await ctx.workerApi.reportPublishingStepResult(attempt.attemptId, {
            step,
            status: "failed",
            reason: error instanceof Error ? error.message : String(error),
          }).catch(() => undefined);
        }
        throw error;
      }
    }

    return {
      attemptId: attempt.attemptId,
      storeId: attempt.storeId,
      status: "succeeded",
      completedSteps: Array.from(completedSet),
      stepOutputs,
    };
  });
}

export function createPublishingHandlers(
  stepExecutor?: PublishingStepExecutor,
): JobHandlerDefinition[] {
  const batchPublishHandler: JobHandlerDefinition = {
    type: "publishing.batch.publish",
    capabilities: ["ziniao"],
    async execute(ctx) {
      const payload = publishingBatchPayloadSchema.parse(ctx.job.payload);
      const checkpointMeta = ctx.job.checkpoint?.metadata ?? {};

      // When workerApi provides cloud publishing endpoints and body has a batch payload
      // (`drafts` array or `confirmed: true`), execute the full cloud batch + per-attempt loop.
      const hasBatchDrafts = Array.isArray(payload.body.drafts);
      if (
        ctx.workerApi?.preparePublishingBatch
        && ctx.workerApi?.getPublishingAttempt
        && hasBatchDrafts
      ) {
        let preparedBatchId =
          typeof checkpointMeta.batchId === "string" ? checkpointMeta.batchId : undefined;
        let attemptIds = readStringArray(checkpointMeta.preparedAttemptIds);
        let prepareSummary: Record<string, unknown> | undefined;

        if (!attemptIds.length) {
          await ctx.reportProgress({
            phase: "preparing_publishing_batch",
            idempotencyKey: payload.idempotencyKey,
          });
          const prepared = await ctx.workerApi.preparePublishingBatch({
            idempotencyKey: payload.idempotencyKey,
            body: payload.body,
          });
          preparedBatchId = prepared.batchId;
          prepareSummary = prepared.summary;
          attemptIds = prepared.items
            .filter((item): item is typeof item & { attemptId: string } =>
              item.ok && typeof item.attemptId === "string" && item.attemptId.length > 0,
            )
            .map((item) => item.attemptId);
          if (attemptIds.length === 0 && prepared.summary.blocked > 0) {
            const firstBlocked = prepared.items.find((item) => !item.ok);
            const reason = firstBlocked
              ? `${firstBlocked.code ?? "draft_not_ready"}: ${firstBlocked.detail ?? "Preflight blocked publishing batch."}`
              : "All combinations in publishing batch were blocked by preflight.";
            throw new FatalJobError("publishing_batch_blocked", reason);
          }
        }

        const completedAttemptSet = new Set<string>(
          readStringArray(checkpointMeta.completedAttemptIds),
        );
        const pausedAttemptId =
          typeof checkpointMeta.pausedAttemptId === "string"
            ? checkpointMeta.pausedAttemptId
            : undefined;
        const pausedCompletedSteps = readCompletedStepsFromCheckpoint(
          checkpointMeta.completedSteps,
        );
        const attemptResults: Record<string, unknown>[] = [];

        for (const attemptId of attemptIds) {
          if (completedAttemptSet.has(attemptId)) {
            continue;
          }
          const attempt = await ctx.workerApi.getPublishingAttempt(attemptId);
          if (attempt.isOpenApi && ctx.workerApi.runOpenApiPublishingAttempt) {
            await ctx.reportProgress({
              phase: "running_openapi_attempt",
              attemptId,
              storeId: attempt.storeId,
            });
            const openApiRes = await ctx.workerApi.runOpenApiPublishingAttempt(attemptId);
            attemptResults.push({
              attemptId,
              storeId: attempt.storeId,
              mode: "openapi",
              ...openApiRes.attempt,
            });
            completedAttemptSet.add(attemptId);
            continue;
          }

          const outcome = await runSingleAttemptSteps({
            ctx,
            attempt,
            idempotencyKey: payload.idempotencyKey,
            body: payload.body,
            ...(stepExecutor ? { stepExecutor } : {}),
            initialCompletedSteps:
              pausedAttemptId === attemptId ? pausedCompletedSteps : [],
            preparedBatchId,
            preparedAttemptIds: attemptIds,
            completedAttemptIds: Array.from(completedAttemptSet),
          });
          attemptResults.push(outcome);
          completedAttemptSet.add(attemptId);
        }

        return {
          ...(preparedBatchId ? { batchId: preparedBatchId } : {}),
          idempotencyKey: payload.idempotencyKey,
          status: "succeeded",
          ...(prepareSummary ? { summary: prepareSummary } : {}),
          attemptIds,
          completedAttemptIds: Array.from(completedAttemptSet),
          attemptResults,
          completedAt: new Date().toISOString(),
        };
      }

      // Direct 10-step fallback mode (preserves compatibility with direct payloads and unit tests).
      const storeId = resolveTargetStoreId(payload.body);
      return await ctx.locks.runExclusive(`store:ziniao:${storeId}`, async () => {
        const completedSteps = readCompletedStepsFromCheckpoint(checkpointMeta.completedSteps);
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
