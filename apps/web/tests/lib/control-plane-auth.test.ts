import { describe, expect, test } from "vitest";
import {
  isControlPlaneTokenValid,
  isPublicControlPlanePath,
  sanitizeReturnTo,
} from "../../src/lib/control-plane-auth.js";

describe("control plane auth helpers", () => {
  test("allows login page and session endpoint without auth cookie", () => {
    expect(isPublicControlPlanePath("/login")).toBe(true);
    expect(isPublicControlPlanePath("/api/control-plane/session")).toBe(true);
    expect(isPublicControlPlanePath("/")).toBe(false);
    expect(isPublicControlPlanePath("/selection-radar")).toBe(false);
  });

  test("sanitizes return path to prevent open redirects", () => {
    expect(sanitizeReturnTo("/selection-radar?packId=1")).toBe("/selection-radar?packId=1");
    expect(sanitizeReturnTo("https://evil.example/phish")).toBe("/");
    expect(sanitizeReturnTo("//evil.example/phish")).toBe("/");
    expect(sanitizeReturnTo("/login")).toBe("/");
    expect(sanitizeReturnTo(undefined)).toBe("/");
  });

  test("validates token with exact constant-time match", () => {
    expect(isControlPlaneTokenValid("secret-123", "secret-123")).toBe(true);
    expect(isControlPlaneTokenValid("secret-124", "secret-123")).toBe(false);
    expect(isControlPlaneTokenValid(null, "secret-123")).toBe(false);
  });
});
