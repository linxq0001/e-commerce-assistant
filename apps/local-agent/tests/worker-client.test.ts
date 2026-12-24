import { describe, expect, test } from "vitest";
import { HttpWorkerClient, WorkerApiError, type FetchLike } from "../src/worker-client.js";

describe("HttpWorkerClient", () => {
  const baseConfig = {
    apiBaseUrl: "https://api.example.test",
    internalApiToken: "secret-internal-token",
    workerId: "mac-worker-test",
    capabilities: ["1688", "ziniao"] as const,
    leaseSeconds: 90,
  };

  test("sends x-internal-token header and parses claimed job response", async () => {
    const calls: Array<{ url: string; method: string; token: string | null }> = [];
    const fetchStub: FetchLike = async (input, init) => {
      const url = typeof input === "string" ? input : input.toString();
      const headers = new Headers(init?.headers);
      calls.push({
        url,
        method: init?.method ?? "GET",
        token: headers.get("x-internal-token"),
      });

      if (url.endsWith("/api/worker/heartbeat")) {
        return new Response(JSON.stringify({ worker: { workerId: "mac-worker-test" } }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }

      if (url.endsWith("/api/worker/jobs/claim")) {
        return new Response(JSON.stringify({ job: null }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }

      return new Response("not found", { status: 404 });
    };

    const client = new HttpWorkerClient({
      config: { ...baseConfig, capabilities: [...baseConfig.capabilities] },
      fetchImpl: fetchStub,
    });

    await client.heartbeat({ status: "idle" });
    const claimed = await client.claimNextJob();

    expect(claimed).toBeNull();
    expect(calls).toEqual([
      {
        url: "https://api.example.test/api/worker/heartbeat",
        method: "POST",
        token: "secret-internal-token",
      },
      {
        url: "https://api.example.test/api/worker/jobs/claim",
        method: "POST",
        token: "secret-internal-token",
      },
    ]);
  });

  test("throws WorkerApiError with status and problem code on non-2xx responses", async () => {
    const fetchStub: FetchLike = async () =>
      new Response(
        JSON.stringify({
          code: "job_lease_mismatch",
          detail: "Job owned by another worker",
        }),
        { status: 409, headers: { "content-type": "application/json" } },
      );

    const client = new HttpWorkerClient({
      config: { ...baseConfig, capabilities: [...baseConfig.capabilities] },
      fetchImpl: fetchStub,
    });

    await expect(
      client.completeJob("job-1", { ok: true }),
    ).rejects.toMatchObject({
      name: "WorkerApiError",
      status: 409,
      code: "job_lease_mismatch",
    } satisfies Partial<WorkerApiError>);
  });
});
