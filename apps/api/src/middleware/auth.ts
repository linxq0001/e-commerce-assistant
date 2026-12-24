import { timingSafeEqual } from "node:crypto";
import type { MiddlewareHandler } from "hono";
import { getCookie } from "hono/cookie";
import { AppError } from "./errors.js";

export const CONTROL_PLANE_TOKEN_COOKIE = "eca_control_token";

const PUBLIC_PATHS = [
  "/api/health",
  "/api/stores/shein-callback",
  "/api/stores/openapi/callback",
  "/api/openapi/shein/callback",
];

const PUBLIC_PATH_PATTERNS = [
  /^\/api\/stores\/[^/]+\/openapi\/exchange-token$/,
];

export function isPublicApiPath(pathname: string): boolean {
  if (PUBLIC_PATHS.some((prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`))) {
    return true;
  }
  return PUBLIC_PATH_PATTERNS.some((pattern) => pattern.test(pathname));
}

export function safeTokenEquals(presented: string | null | undefined, expected: string): boolean {
  if (!presented || !expected) {
    return false;
  }
  const presentedBuf = Buffer.from(presented, "utf8");
  const expectedBuf = Buffer.from(expected, "utf8");
  if (presentedBuf.length !== expectedBuf.length) {
    return false;
  }
  return timingSafeEqual(presentedBuf, expectedBuf);
}

export function extractBearerToken(authorizationHeader: string | undefined): string | null {
  const trimmed = authorizationHeader?.trim();
  if (!trimmed?.startsWith("Bearer ")) {
    return null;
  }
  const token = trimmed.slice("Bearer ".length).trim();
  return token.length > 0 ? token : null;
}

export function createControlPlaneAuthMiddleware(
  getExpectedToken: () => string | undefined,
): MiddlewareHandler {
  return async (c, next) => {
    if (isPublicApiPath(c.req.path) || c.req.path.startsWith("/api/worker/")) {
      await next();
      return;
    }

    const expected = getExpectedToken()?.trim();
    if (!expected) {
      await next();
      return;
    }

    const presented =
      extractBearerToken(c.req.header("authorization"))
      ?? c.req.header("x-control-plane-token")?.trim()
      ?? getCookie(c, CONTROL_PLANE_TOKEN_COOKIE)?.trim()
      ?? null;

    if (!safeTokenEquals(presented, expected)) {
      throw new AppError({
        status: 401,
        code: "control_plane_auth_required",
        title: "Authentication required",
        detail: "Provide a valid control plane access token.",
      });
    }

    await next();
  };
}

export function createWorkerAuthMiddleware(
  getInternalToken: () => string | undefined,
): MiddlewareHandler {
  return async (c, next) => {
    const expected = getInternalToken()?.trim();
    if (!expected) {
      throw new AppError({
        status: 503,
        code: "worker_auth_not_configured",
        title: "Worker authentication not configured",
        detail: "INTERNAL_API_TOKEN must be configured to accept local agent requests.",
      });
    }

    const presented =
      c.req.header("x-internal-token")?.trim()
      ?? extractBearerToken(c.req.header("authorization"));

    if (!safeTokenEquals(presented, expected)) {
      throw new AppError({
        status: 401,
        code: "internal_authentication_required",
        title: "Internal authentication required",
        detail: "Provide a valid X-Internal-Token for local agent endpoints.",
      });
    }

    await next();
  };
}
