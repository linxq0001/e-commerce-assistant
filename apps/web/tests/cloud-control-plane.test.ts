import { describe, expect, test, vi } from "vitest";
import {
  enqueueCloudQueueJob,
  listCloudActiveWorkers,
  listCloudQueueJobs,
  readControlPlaneConfig,
  resolveSheinOAuthCallbackUrl,
  resumeCloudPausedJob,
} from "../src/lib/cloud-control-plane";
import {
  extractPresentedControlPlaneToken,
  isControlPlaneTokenValid,
  isPublicControlPlanePath,
} from "../src/lib/control-plane-auth";

const CLOUD_APP_BASE = "https://app.ecacloudlocal.dpdns.org";
const LOCAL_ORIGIN = "http://127.0.0.1:3000";

describe("cloud control plane", () => {
  test("resolves deployment mode, service endpoints, and SHEIN OAuth callback URL", () => {
    const cloudConfig = readControlPlaneConfig({
      DEPLOYMENT_MODE: "cloud",
      NEXT_PUBLIC_APP_URL: `${CLOUD_APP_BASE}/`,
      CONTROL_PLANE_ACCESS_TOKEN: "secret-token",
      COLLECTION_SERVICE_URL: "http://127.0.0.1:15101/",
      COLLECTION_SERVICE_TOKEN: "col-tok",
      STORE_SERVICE_URL: "http://127.0.0.1:15104",
      STORE_SERVICE_TOKEN: "store-tok",
    });
    expect(cloudConfig.deploymentMode).toBe("cloud");
    expect(cloudConfig.publicAppUrl).toBe(CLOUD_APP_BASE);
    expect(cloudConfig.services.collection).toEqual({
      baseUrl: "http://127.0.0.1:15101",
      token: "col-tok",
    });
    expect(cloudConfig.services.store).toEqual({
      baseUrl: "http://127.0.0.1:15104",
      token: "store-tok",
    });

    expect(
      resolveSheinOAuthCallbackUrl(LOCAL_ORIGIN, { NEXT_PUBLIC_APP_URL: CLOUD_APP_BASE }),
    ).toBe(`${CLOUD_APP_BASE}/stores/openapi/callback`);
    expect(resolveSheinOAuthCallbackUrl(LOCAL_ORIGIN, {})).toBe(
      `${LOCAL_ORIGIN}/stores/openapi/callback`,
    );
  });

  test("enqueues, lists, resumes jobs, and reads active workers via microservice HTTP endpoints", async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    const fetchMock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      calls.push({ url, init });
      if (url.endsWith("/v1/control-plane/jobs") && init?.method === "POST") {
        return new Response(
          JSON.stringify({
            service: "publishing-service",
            job: {
              jobId: "job-1",
              kind: "shein.publish",
              status: "queued",
              payload: { draftId: "d-1" },
              requiredCapabilities: ["ziniao"],
              claimedBy: null,
              claimedAt: null,
              checkpoint: null,
              result: null,
              errorMessage: null,
              createdAt: "2026-12-22T01:00:00.000Z",
              updatedAt: "2026-12-22T01:00:00.000Z",
            },
          }),
          { status: 201 },
        );
      }
      if (url.includes("/v1/control-plane/jobs?") && init?.method === "GET") {
        return new Response(
          JSON.stringify({
            service: "publishing-service",
            jobs: [
              {
                jobId: "job-1",
                kind: "shein.publish",
                status: "queued",
                payload: { draftId: "d-1" },
                requiredCapabilities: ["ziniao"],
                claimedBy: null,
                claimedAt: null,
                checkpoint: null,
                result: null,
                errorMessage: null,
                createdAt: "2026-12-22T01:00:00.000Z",
                updatedAt: "2026-12-22T01:00:00.000Z",
              },
            ],
          }),
          { status: 200 },
        );
      }
      if (url.endsWith("/v1/control-plane/jobs/job-1/resume") && init?.method === "POST") {
        return new Response(
          JSON.stringify({
            service: "publishing-service",
            job: {
              jobId: "job-1",
              kind: "shein.publish",
              status: "queued",
              payload: { draftId: "d-1" },
              requiredCapabilities: ["ziniao"],
              claimedBy: null,
              claimedAt: null,
              checkpoint: { step: "captcha" },
              result: null,
              errorMessage: null,
              createdAt: "2026-12-22T01:00:00.000Z",
              updatedAt: "2026-12-22T01:05:00.000Z",
            },
          }),
          { status: 200 },
        );
      }
      return new Response(
        JSON.stringify({
          service: "store-service",
          workers: [
            {
              workerId: "local-mac-store-01",
              heartbeatAt: "2026-12-22T01:05:00.000Z",
              capabilities: ["ziniao"],
              hostname: "macbook-pro",
              serviceName: "store-service",
              online: true,
            },
          ],
        }),
        { status: 200 },
      );
    }) as unknown as typeof fetch;

    const config = readControlPlaneConfig({
      DEPLOYMENT_MODE: "cloud",
      PUBLISHING_SERVICE_URL: "http://127.0.0.1:15102",
      PUBLISHING_SERVICE_TOKEN: "pub-secret",
      STORE_SERVICE_URL: "http://127.0.0.1:15104",
      STORE_SERVICE_TOKEN: "store-secret",
    });

    const job = await enqueueCloudQueueJob(
      {
        jobId: "job-1",
        service: "publishing",
        kind: "shein.publish",
        payload: { draftId: "d-1" },
        requiredCapabilities: ["ziniao"],
      },
      { config, fetchImpl: fetchMock },
    );
    expect(job.jobId).toBe("job-1");
    expect(calls[0]?.url).toBe("http://127.0.0.1:15102/v1/control-plane/jobs");
    expect((calls[0]?.init?.headers as Record<string, string>).authorization).toBe("Bearer pub-secret");

    const listed = await listCloudQueueJobs("publishing", {
      status: "queued",
      limit: 20,
      config,
      fetchImpl: fetchMock,
    });
    expect(listed).toHaveLength(1);
    expect(calls[1]?.url).toBe("http://127.0.0.1:15102/v1/control-plane/jobs?status=queued&limit=20");

    const resumed = await resumeCloudPausedJob("publishing", "job-1", {
      config,
      fetchImpl: fetchMock,
    });
    expect(resumed?.status).toBe("queued");
    expect(resumed?.checkpoint).toEqual({ step: "captcha" });

    const workers = await listCloudActiveWorkers("store", {
      config,
      fetchImpl: fetchMock,
    });
    expect(workers).toHaveLength(1);
    expect(workers[0]?.online).toBe(true);
    expect(workers[0]?.capabilities).toEqual(["ziniao"]);
    expect(calls[3]?.url).toBe("http://127.0.0.1:15104/v1/control-plane/health");
  });

  test("validates control plane tokens and exempts SHEIN OAuth callback and health routes", () => {
    expect(isPublicControlPlanePath("/stores/shein-callback")).toBe(true);
    expect(isPublicControlPlanePath("/stores/openapi/callback")).toBe(true);
    expect(isPublicControlPlanePath("/api/stores/store-1/openapi/exchange-token")).toBe(true);
    expect(isPublicControlPlanePath("/api/stores/store-1/openapi/credentials")).toBe(false);
    expect(isPublicControlPlanePath("/api/control-plane/health")).toBe(true);
    expect(isPublicControlPlanePath("/api/control-plane/jobs")).toBe(false);
    expect(isPublicControlPlanePath("/stores")).toBe(false);

    expect(
      extractPresentedControlPlaneToken({ authorizationHeader: "Bearer tok-123" }),
    ).toBe("tok-123");
    expect(
      extractPresentedControlPlaneToken({ customHeader: "tok-456" }),
    ).toBe("tok-456");
    expect(
      extractPresentedControlPlaneToken({ cookieToken: "tok-789" }),
    ).toBe("tok-789");

    expect(isControlPlaneTokenValid("secret-1", "secret-1")).toBe(true);
    expect(isControlPlaneTokenValid("secret-2", "secret-1")).toBe(false);
    expect(isControlPlaneTokenValid(null, "secret-1")).toBe(false);
  });
});
