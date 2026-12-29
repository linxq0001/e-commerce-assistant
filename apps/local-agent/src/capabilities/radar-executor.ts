import { FatalJobError, PausedAuthError } from "../errors.js";
import type { RadarCommandExecutor } from "./radar.js";

function isPausedAuthCode(code: string): boolean {
  return /login|auth|captcha|profile_busy|profile_in_use|ziniao/i.test(code);
}

function extractDetail(body: unknown): string | undefined {
  if (!body || typeof body !== "object" || Array.isArray(body)) return undefined;
  const record = body as Record<string, unknown>;
  const detail = record.detail ?? record.message ?? record.error;
  return typeof detail === "string" && detail.trim() ? detail.trim() : undefined;
}

function extractCode(body: unknown): string {
  if (!body || typeof body !== "object" || Array.isArray(body)) return "";
  const code = (body as Record<string, unknown>).code;
  return typeof code === "string" ? code : "";
}

function shouldCollectLiveAnalysis(cleanPath: string, body: Record<string, unknown>): boolean {
  if (cleanPath !== "/v2/radar/signals/refresh") return false;
  if (body.mode === "live_store") return true;
  const sourceType = typeof body.sourceType === "string" ? body.sourceType : "";
  if (sourceType.startsWith("external_")) return false;
  if (body.mode === "local_csv") return false;
  return typeof body.storeId === "string" && body.storeId.trim().length > 0;
}

export function createRealRadarExecutor(): RadarCommandExecutor {
  return {
    async executeCommand(ctx, payload) {
      if (!ctx.workerApi.executeSelectionRadarCommand) {
        throw new FatalJobError(
          "radar_worker_api_missing",
          "Worker API client does not implement executeSelectionRadarCommand.",
        );
      }

      const cleanPath = payload.path.split("?")[0] ?? payload.path;
      let liveAnalysis: Record<string, unknown> | undefined;
      const forwardBody: Record<string, unknown> = { ...payload.body };

      if (shouldCollectLiveAnalysis(cleanPath, payload.body)) {
        const storeId =
          typeof payload.body.storeId === "string" && payload.body.storeId.trim()
            ? payload.body.storeId.trim()
            : "default-radar-store";
        const externalStoreId =
          typeof payload.body.externalStoreId === "string" && payload.body.externalStoreId.trim()
            ? payload.body.externalStoreId.trim()
            : storeId;
        try {
          liveAnalysis = await ctx.ziniao.runMarketAnalysis({
            externalStoreId,
            storeId,
            mode: "keywords",
            query: payload.body,
          });
          forwardBody.liveAnalysis = liveAnalysis;
          forwardBody.mode = "live_store";
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          const errorCode = error && typeof error === "object" && "code" in error
            ? String((error as { code?: unknown }).code ?? "")
            : "";
          if (
            errorCode === "store_connection_required"
            || /needs_login|login_required|login required|unauth|captcha|profile.*busy|profile.*use|store.*not.*open|store_connection_required|账号登录|扫码登录|安全验证/i.test(message)
          ) {
            throw new PausedAuthError({
              reason: message,
              code: "ziniao_radar_auth_required",
              metadata: { path: payload.path, storeId },
            });
          }
          throw error;
        }
      }

      const result = await ctx.workerApi.executeSelectionRadarCommand({
        method: payload.method,
        path: payload.path,
        body: forwardBody,
      });

      const code = extractCode(result.body);
      const detail = extractDetail(result.body);
      if (result.status === 401 || result.status === 409 || isPausedAuthCode(code)) {
        throw new PausedAuthError({
          reason: detail ?? `Radar command paused with HTTP status ${result.status}.`,
          code: code || `radar_paused_${result.status}`,
          metadata: { path: payload.path, httpStatus: result.status },
        });
      }

      if (result.status >= 400) {
        throw new FatalJobError(
          code || "radar_command_failed",
          detail ?? `Radar command failed with HTTP status ${result.status}.`,
        );
      }

      return {
        path: payload.path,
        status: "completed",
        httpStatus: result.status,
        data: result.body,
        ...(liveAnalysis ? { analysis: liveAnalysis } : {}),
        completedAt: new Date().toISOString(),
      };
    },
  };
}
