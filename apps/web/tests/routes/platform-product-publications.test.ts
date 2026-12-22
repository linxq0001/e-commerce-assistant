import { beforeEach, describe, expect, test, vi } from "vitest";

const publishingServiceFetch = vi.hoisted(() => vi.fn());
vi.mock("@/lib/publishing-service-client", () => ({ publishingServiceFetch }));

import { POST } from "../../src/app/api/publishing/publication-attempts/bulk/route.js";
import { POST as preflightDraft } from "../../src/app/api/publishing/platform-drafts/[draftId]/preflight/route.js";
import { POST as publishDraft } from "../../src/app/api/publishing/platform-drafts/[draftId]/publish/route.js";

beforeEach(() => publishingServiceFetch.mockReset());

describe("platform product publication route", () => {
  test("preflights selected stores through the publishing-draft endpoint", async () => {
    publishingServiceFetch.mockResolvedValue(Response.json({ draftId: "draft-1", revisionId: "revision-1", items: [] }));

    const response = await preflightDraft(new Request("http://web.local/api/publishing/platform-drafts/draft-1/preflight", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ storeIds: ["store-1", "store-2"] }),
    }), { params: Promise.resolve({ draftId: "draft-1" }) });

    expect(response.status).toBe(200);
    expect(publishingServiceFetch).toHaveBeenCalledWith("/v1/platform-drafts/draft-1/preflight", expect.objectContaining({
      method: "POST",
      body: JSON.stringify({ storeIds: ["store-1", "store-2"] }),
    }));
  });

  test("publishes the selected stores with an explicit confirmation and idempotency key", async () => {
    publishingServiceFetch.mockResolvedValue(Response.json({ draftId: "draft-1", items: [{ storeId: "store-1", ok: true }] }, { status: 202 }));

    const response = await publishDraft(new Request("http://web.local/api/publishing/platform-drafts/draft-1/publish", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ storeIds: ["store-1"], revisionId: "revision-1", confirmed: true, idempotencyKey: "publish-key-1" }),
    }), { params: Promise.resolve({ draftId: "draft-1" }) });

    expect(response.status).toBe(202);
    const [path, init] = publishingServiceFetch.mock.calls[0] as [string, RequestInit];
    expect(path).toBe("/v1/platform-drafts/draft-1/publish");
    expect(init.headers).toEqual(expect.objectContaining({ "idempotency-key": "publish-key-1" }));
    expect(JSON.parse(String(init.body))).toEqual({ storeIds: ["store-1"], revisionId: "revision-1", confirmed: true, preflightIfNeeded: true });
  });

  test("confirms every selected draft through the bulk publication endpoint", async () => {
    publishingServiceFetch.mockResolvedValue(Response.json({ items: [
      { ok: true, draftId: "draft-1", attemptId: "attempt-1" },
      { ok: true, draftId: "draft-2", attemptId: "attempt-2" },
    ] }));

    const response = await POST(new Request("http://web.local/api/publishing/publication-attempts/bulk", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ draftIds: ["draft-1", "draft-2"] }),
    }));

    expect(response.status).toBe(200);
    const [path, init] = publishingServiceFetch.mock.calls[0] as [string, RequestInit];
    expect(path).toBe("/v1/publication-attempts/bulk");
    expect(init.method).toBe("POST");
    const body = JSON.parse(String(init.body)) as { items: Array<{ draftId: string; idempotencyKey: string }> };
    expect(body.items.map((item) => item.draftId)).toEqual(["draft-1", "draft-2"]);
    expect(body.items.every((item) => item.idempotencyKey.length > 0)).toBe(true);
  });

  test("rejects empty draft selections without calling the service", async () => {
    const response = await POST(new Request("http://web.local/api/publishing/publication-attempts/bulk", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ draftIds: [] }),
    }));

    expect(response.status).toBe(400);
    expect(publishingServiceFetch).not.toHaveBeenCalled();
  });
});
