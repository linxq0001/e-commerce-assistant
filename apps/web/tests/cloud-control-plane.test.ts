import { describe, expect, test, vi } from "vitest";
import {
  enqueueCloudQueueJob,
  listCloudActiveWorkers,
  readControlPlaneConfig,
  resolveSheinOAuthCallbackUrl,
  resumeCloudPausedJob,
} from "../src/lib/cloud-control-plane";
import {
  extractPresentedControlPlaneToken,
  isControlPlaneTokenValid,
  isPublicControlPlanePath,
} from "../src/lib/control-plane-auth";

const SUPABASE_BASE = "supabase-mock-origin";
const CLOUD_APP_BASE = "cloud-app-origin";
const LOCAL_ORIGIN = "local-dev-origin";

describe("cloud control plane", () => {
  test("resolves deployment mode and SHEIN OAuth callback URL", () => {
    const cloudConfig = readControlPlaneConfig({
      DEPLOYMENT_MODE: "cloud",
      NEXT_PUBLIC_APP_URL: `${CLOUD_APP_BASE}/`,
      NEXT_PUBLIC_SUPABASE_URL: `${SUPABASE_BASE}/`,
      SUPABASE_SERVICE_ROLE_KEY: "srv-key",
      CONTROL_PLANE_ACCESS_TOKEN: "secret-token",
    });
    expect(cloudConfig.deploymentMode).toBe("cloud");
    expect(cloudConfig.publicAppUrl).toBe(CLOUD_APP_BASE);
    expect(cloudConfig.supabaseUrl).toBe(SUPABASE_BASE);

    expect(
      resolveSheinOAuthCallbackUrl(LOCAL_ORIGIN, { NEXT_PUBLIC_APP_URL: CLOUD_APP_BASE }),
    ).toBe(`${CLOUD_APP_BASE}/stores/shein-callback`);
    expect(resolveSheinOAuthCallbackUrl(LOCAL_ORIGIN, {})).toBe(
      `${LOCAL_ORIGIN}/stores/shein-callback`,
    );
  });

  test("enqueues, resumes jobs, and reads active workers against Supabase REST schema profiles", async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    const fetchMock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      calls.push({ url, init });
      if (url.includes("/rest/v1/persisted_jobs") && init?.method === "POST") {
        return new Response(
          JSON.stringify([
            {
              job_id: "job-1",
              kind: "shein.publish",
              status: "queued",
              payload_json: JSON.stringify({ draftId: "d-1" }),
              required_capabilities_json: JSON.stringify(["ziniao"]),
              created_at: "2026-12-22T01:00:00.000Z",
              updated_at: "2026-12-22T01:00:00.000Z",
            },
          ]),
          { status: 201 },
        );
      }
      if (url.includes("/rest/v1/persisted_jobs") && init?.method === "PATCH") {
        return new Response(
          JSON.stringify([
            {
              job_id: "job-1",
              kind: "shein.publish",
              status: "queued",
              payload_json: JSON.stringify({ draftId: "d-1" }),
              required_capabilities_json: JSON.stringify(["ziniao"]),
              checkpoint_json: JSON.stringify({ step: "captcha" }),
              created_at: "2026-12-22T01:00:00.000Z",
              updated_at: "2026-12-22T01:05:00.000Z",
            },
          ]),
          { status: 200 },
        );
      }
      return new Response(
        JSON.stringify([
          {
            worker_id: "local-mac-store-01",
            heartbeat_at: "2026-12-22T01:05:00.000Z",
            capabilities_json: JSON.stringify(["ziniao"]),
            hostname: "macbook-pro",
            service_name: "store-service",
          },
        ]),
        { status: 200 },
      );
    }) as unknown as typeof fetch;

    const config = {
      deploymentMode: "cloud" as const,
      publicAppUrl: CLOUD_APP_BASE,
      supabaseUrl: SUPABASE_BASE,
      supabaseServiceRoleKey: "srv-key",
      accessToken: null,
    };

    const job = await enqueueCloudQueueJob(
      {
        jobId: "job-1",
        service: "publishing",
        kind: "shein.publish",
        payload: { draftId: "d-1" },
        requiredCapabilities: ["Ziniao"],
      },
      { config, fetchImpl: fetchMock, now: new Date("2026-12-22T01:00:00.000Z") },
    );
    expect(job.jobId).toBe("job-1");
    expect(job.requiredCapabilities).toEqual(["ziniao"]);
    expect((calls[0]?.init?.headers as Record<string, string>)["content-profile"]).toBe("publishing");

    const resumed = await resumeCloudPausedJob("publishing", "job-1", {
      config,
      fetchImpl: fetchMock,
      now: new Date("2026-12-22T01:05:00.000Z"),
    });
    expect(resumed?.status).toBe("queued");
    expect(resumed?.checkpoint).toEqual({ step: "captcha" });

    const workers = await listCloudActiveWorkers("store", {
      config,
      fetchImpl: fetchMock,
      now: new Date("2026-12-22T01:05:05.000Z"),
    });
    expect(workers).toHaveLength(1);
    expect(workers[0]?.online).toBe(true);
    expect(workers[0]?.capabilities).toEqual(["ziniao"]);
  });

  test("validates control plane tokens and exempts SHEIN OAuth callback and health routes", () => {
    expect(isPublicControlPlanePath("/stores/shein-callback")).toBe(true);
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
