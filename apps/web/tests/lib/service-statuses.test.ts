import { afterEach, expect, test, vi } from "vitest";
import { loadServiceStatuses } from "../../src/lib/service-statuses.js";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

test.each([
  ["local", 2_000],
  ["cloud", 6_000],
])("uses the health check timeout for %s deployment", async (mode, timeoutMs) => {
  vi.stubEnv("DEPLOYMENT_MODE", mode);
  const timeout = vi.spyOn(AbortSignal, "timeout");
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue({
    ok: true,
    json: async () => ({ status: "available" }),
  }));

  const localHost = "127.0.0.1";
  const statuses = await loadServiceStatuses({
    collection: { baseUrl: `http://${localHost}:4000`, token: "test-token" },
    publishing: { baseUrl: `http://${localHost}:4000`, token: "test-token" },
  });

  expect(statuses.collection).toEqual({ status: "available" });
  expect(timeout.mock.calls).toEqual([[timeoutMs]]);
});
