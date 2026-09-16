import { beforeEach, describe, expect, test, vi } from "vitest";

const publishingServiceFetch = vi.hoisted(() => vi.fn());
vi.mock("@/lib/publishing-service-client", () => ({ publishingServiceFetch }));

import { POST as preflightBatch } from "../../src/app/api/publishing/platform-drafts/batch-preflight/route.js";
import { POST as publishBatch } from "../../src/app/api/publishing/platform-drafts/batch-publish/route.js";
import { POST as runCopyAction } from "../../src/app/api/publishing/platform-drafts/[draftId]/copy/[action]/route.js";

beforeEach(() => publishingServiceFetch.mockReset());

function respond(body: unknown, status = 200) {
  return () => new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

describe("batch publishing routes", () => {
  test("forwards the batch preflight body to the publishing service", async () => {
    publishingServiceFetch.mockImplementation(respond({ items: [] }));
    const body = {
      platform: "shein-us-marketplace",
      drafts: [{ draftId: "draft-1", revisionId: "revision-1" }],
      storeIds: ["store-1"],
    };

    const response = await preflightBatch(new Request(
      "http://web.local/api/publishing/platform-drafts/batch-preflight",
      { method: "POST", body: JSON.stringify(body) },
    ));

    expect(response.status).toBe(200);
    const [path, init] = publishingServiceFetch.mock.calls[0] as [string, RequestInit];
    expect(path).toBe("/v1/platform-drafts/batch-preflight");
    expect(JSON.parse(String(init.body))).toEqual(body);
    expect(JSON.stringify(init)).not.toContain("publishing-secret");
  });

  test("requires an idempotency key for the batch confirmation", async () => {
    const missing = await publishBatch(new Request(
      "http://web.local/api/publishing/platform-drafts/batch-publish",
      { method: "POST", body: "{}" },
    ));
    expect(missing.status).toBe(400);
    expect(publishingServiceFetch).not.toHaveBeenCalled();

    publishingServiceFetch.mockImplementation(respond({ batchId: "batch-1", items: [] }, 202));
    const forwarded = await publishBatch(new Request(
      "http://web.local/api/publishing/platform-drafts/batch-publish",
      { method: "POST", body: JSON.stringify({ platform: "shein-us-marketplace" }), headers: { "idempotency-key": "batch-key" } },
    ));
    expect(forwarded.status).toBe(202);
    expect(publishingServiceFetch).toHaveBeenCalledWith("/v1/platform-drafts/batch-publish", expect.objectContaining({
      method: "POST",
      headers: expect.objectContaining({ "idempotency-key": "batch-key" }),
    }));
  });

  test("forwards copy confirmation and regeneration and rejects unknown actions", async () => {
    publishingServiceFetch.mockImplementation(respond({ draftId: "draft-1" }));
    for (const action of ["confirm", "regenerate"]) {
      const response = await runCopyAction(
        new Request("http://web.local/x", { method: "POST" }),
        { params: Promise.resolve({ draftId: "draft-1", action }) },
      );
      expect(response.status).toBe(200);
      expect(publishingServiceFetch).toHaveBeenLastCalledWith(
        `/v1/platform-drafts/draft-1/copy/${action}`,
        { method: "POST" },
      );
    }

    const invalid = await runCopyAction(
      new Request("http://web.local/x", { method: "POST" }),
      { params: Promise.resolve({ draftId: "draft-1", action: "delete" }) },
    );
    expect(invalid.status).toBe(400);
  });
});
