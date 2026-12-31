import {
  marketingExecuteDiscountJobPayloadSchema,
  marketingInspectJobPayloadSchema,
} from "@commerce/contracts";
import { FatalJobError, PausedAuthError } from "../errors.js";
import type { JobHandlerDefinition } from "../types.js";

function resolveStoreLockKey(storeId: string, externalStoreId?: string): string {
  return externalStoreId ? `store:ziniao:${externalStoreId}` : `store:${storeId}`;
}

export function createMarketingHandlers(): JobHandlerDefinition[] {
  const inspectHandler: JobHandlerDefinition = {
    type: "marketing.shein.inspect",
    capabilities: ["ziniao"],
    async execute(ctx) {
      const payload = marketingInspectJobPayloadSchema.parse(ctx.job.payload);
      const lockKey = resolveStoreLockKey(payload.storeId, payload.externalStoreId);
      return await ctx.locks.runExclusive(lockKey, async () => {
        await ctx.reportProgress({
          phase: "marketing_inspect",
          storeId: payload.storeId,
          trigger: payload.trigger,
        });
        if (!ctx.ziniao.runMarketingInspect) {
          throw new FatalJobError(
            "marketing_inspect_unsupported",
            "Current Ziniao bridge does not support marketing inspection.",
          );
        }
        const externalStoreId = payload.externalStoreId ?? payload.storeId;
        const result = await ctx.ziniao.runMarketingInspect({
          externalStoreId,
          storeId: payload.storeId,
          ...(payload.externalStoreName ? { externalStoreName: payload.externalStoreName } : {}),
        });
        if (result.status === "blocked_captcha") {
          throw new FatalJobError(
            "blocked_captcha",
            result.errorDetail ?? "needs_human: 检测到图形验证码或安全验证，已停止巡检。",
          );
        }
        if (result.status === "needs_login") {
          throw new PausedAuthError({
            reason: `Ziniao store ${payload.externalStoreName ?? payload.storeName ?? externalStoreId} requires manual login`,
            code: result.errorCode ?? "ziniao_login_required",
            metadata: {
              storeId: payload.storeId,
              externalStoreId,
            },
          });
        }
        return result as unknown as Record<string, unknown>;
      });
    },
  };

  const executeDiscountHandler: JobHandlerDefinition = {
    type: "marketing.shein.execute_discount",
    capabilities: ["ziniao"],
    async execute(ctx) {
      const payload = marketingExecuteDiscountJobPayloadSchema.parse(ctx.job.payload);
      const lockKey = resolveStoreLockKey(payload.storeId, payload.externalStoreId);
      return await ctx.locks.runExclusive(lockKey, async () => {
        await ctx.reportProgress({
          phase: "marketing_execute_discount",
          storeId: payload.storeId,
          proposalId: payload.proposalId,
          actionMode: payload.actionMode,
          dryRun: payload.dryRun,
        });
        if (!ctx.ziniao.runMarketingExecuteDiscount) {
          throw new FatalJobError(
            "marketing_execute_discount_unsupported",
            "Current Ziniao bridge does not support marketing discount execution.",
          );
        }
        const result = await ctx.ziniao.runMarketingExecuteDiscount(payload);
        if (result.status === "blocked_captcha") {
          throw new FatalJobError(
            "blocked_captcha",
            result.errorDetail ?? "needs_human: 检测到图形验证码或安全验证，已停止执行。",
          );
        }
        if (result.status === "needs_login") {
          throw new PausedAuthError({
            reason: `Ziniao store ${payload.externalStoreName ?? payload.storeName ?? payload.storeId} requires manual login`,
            code: result.errorCode ?? "ziniao_login_required",
            metadata: {
              storeId: payload.storeId,
              proposalId: payload.proposalId,
            },
          });
        }
        return result as unknown as Record<string, unknown>;
      });
    },
  };

  return [inspectHandler, executeDiscountHandler];
}
