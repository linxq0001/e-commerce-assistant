import { beforeEach, describe, expect, test, vi } from "vitest";

const publishingServiceFetch = vi.hoisted(() => vi.fn());
vi.mock("@/lib/publishing-service-client", () => ({ publishingServiceFetch }));
import { publishingServiceUnavailable } from "@/lib/publishing-route-response";

import { GET as listTasks } from "../../src/app/api/publishing/publication-tasks/route.js";
import { POST as runTaskCommand } from "../../src/app/api/publishing/publication-tasks/[attemptId]/[command]/route.js";
import { GET as listHistory } from "../../src/app/api/publishing/publication-history/route.js";
import { GET as getEligibility } from "../../src/app/api/publishing/publication-history/eligibility/route.js";
import { DELETE as removeHistory } from "../../src/app/api/publishing/publication-history/[historyId]/route.js";

beforeEach(() => publishingServiceFetch.mockReset());

/** 真实 fetch 的 body 只能读一次，所以每次调用都返回一个新的 Response。 */
function respond(body: unknown, init: ResponseInit = { status: 200 }) {
  return () => new Response(JSON.stringify(body), {
    ...init,
    headers: { "content-type": "application/json" },
  });
}

describe("publication console routes", () => {
  test("forwards the task list and history filters without exposing the service token", async () => {
    publishingServiceFetch.mockImplementation(respond({ items: [] }));

    const tasks = await listTasks(new Request("http://web.local/api/publishing/publication-tasks?limit=200"));
    expect(tasks.status).toBe(200);
    expect(publishingServiceFetch).toHaveBeenCalledWith("/v1/publication-tasks?limit=200");

    const history = await listHistory(new Request(
      "http://web.local/api/publishing/publication-history?platform=shein-us-marketplace&productCode=M59-82&page=2",
    ));
    expect(history.status).toBe(200);
    expect(publishingServiceFetch).toHaveBeenLastCalledWith(
      "/v1/publication-history?platform=shein-us-marketplace&productCode=M59-82&page=2",
    );

    await getEligibility(new Request(
      "http://web.local/api/publishing/publication-history/eligibility?productCode=M59-82&platform=shein-us-marketplace",
    ));
    expect(publishingServiceFetch).toHaveBeenLastCalledWith(
      "/v1/publication-history/eligibility?productCode=M59-82&platform=shein-us-marketplace",
    );
    expect(JSON.stringify(publishingServiceFetch.mock.calls)).not.toContain("publishing-secret");
  });

  test("forwards pause, resume and cancel to the publishing service", async () => {
    publishingServiceFetch.mockImplementation(respond({}));
    for (const command of ["pause", "resume", "cancel"]) {
      const response = await runTaskCommand(
        new Request("http://web.local/x", { method: "POST" }),
        { params: Promise.resolve({ attemptId: "attempt-1", command }) },
      );
      expect(response.status).toBe(200);
      expect(publishingServiceFetch).toHaveBeenLastCalledWith(
        `/v1/publication-tasks/attempt-1/${command}`,
        { method: "POST" },
      );
    }
  });

  test("rejects an unknown task command before calling the service", async () => {
    const response = await runTaskCommand(
      new Request("http://web.local/x", { method: "POST" }),
      { params: Promise.resolve({ attemptId: "attempt-1", command: "restart" }) },
    );
    expect(response.status).toBe(400);
    expect(publishingServiceFetch).not.toHaveBeenCalled();
  });

  test("keeps the service problem details when a command conflicts", async () => {
    publishingServiceFetch.mockImplementation(respond({
      code: "publication_result_already_recorded",
      detail: "This publication already has a platform result and cannot be ended here.",
    }, { status: 409 }));

    const response = await runTaskCommand(
      new Request("http://web.local/x", { method: "POST" }),
      { params: Promise.resolve({ attemptId: "attempt-1", command: "cancel" }) },
    );
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ code: "publication_result_already_recorded" });
  });

  test.each(["", "?scope=store", "?scope=product"])("forwards deletion scope %s", async (query) => {
    publishingServiceFetch.mockImplementation(respond({
      historyId: "attempt-1", removedAt: "2026-09-16T02:00:00.000Z", alreadyRemoved: false,
    }));

    const response = await removeHistory(new Request("http://web.local/x" + query, { method: "DELETE" }), {
      params: Promise.resolve({ historyId: "attempt-1" }),
    });
    expect(response.status).toBe(200);
    expect(publishingServiceFetch).toHaveBeenCalledWith(
      "/v1/publication-history/attempt-1" + query,
      { method: "DELETE" },
    );
  });

});

describe("publishing service fallback", () => {
  test("reports a friendly problem when the publishing service is unreachable", async () => {
    const response = publishingServiceUnavailable();
    expect(response.status).toBe(502);
    expect(await response.json()).toMatchObject({ code: "publishing_service_unavailable" });
  });
});
