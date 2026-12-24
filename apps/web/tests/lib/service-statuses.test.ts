import { afterEach, expect, test, vi } from "vitest";
import { loadServiceStatuses } from "../../src/lib/service-statuses.js";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

test.each([
  ["local", 1_500],
  ["cloud", 6_000],
])("uses the health check timeout for %s deployment", async (mode, timeoutMs) => {
  vi.stubEnv("DEPLOYMENT_MODE", mode);
  const timeout = vi.spyOn(AbortSignal, "timeout");
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue({
    ok: true,
    json: async () => ({ service: "collection-service", status: "available" }),
  }));

  const statuses = await loadServiceStatuses({
    collection: { baseUrl: "http://127.0.0.1:4101", token: "test-token" },
    publishing: { baseUrl: "http://127.0.0.1:4102", token: "test-token" },
  });

  expect(statuses.collection).toEqual({ status: "available" });
  expect(timeout.mock.calls).toEqual(Array.from({ length: 7 }, () => [timeoutMs]));
});
