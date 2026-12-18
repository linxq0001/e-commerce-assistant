import { beforeEach, describe, expect, test, vi } from "vitest";

const publishingServiceFetch = vi.hoisted(() => vi.fn());
vi.mock("@/lib/publishing-service-client", () => ({ publishingServiceFetch }));

import { POST } from "../../../../../src/app/api/publishing/platform-drafts/[draftId]/category-resolution/route.js";

beforeEach(() => publishingServiceFetch.mockReset());

describe("platform draft category resolution route", () => {
  test("forwards local-only reruns without requesting a catalog refresh", async () => {
    publishingServiceFetch.mockResolvedValue(new Response(JSON.stringify({ resolution: {} }), { status: 200 }));

    await POST(new Request("http://web.local/api/publishing/platform-drafts/draft-1/category-resolution", {
      method: "POST",
      body: JSON.stringify({ refreshCatalog: false, localOnly: true, rerun: true }),
    }), { params: Promise.resolve({ draftId: "draft-1" }) });

    expect(publishingServiceFetch).toHaveBeenCalledWith(
      "/v1/platform-drafts/draft-1/category-resolution",
      expect.objectContaining({ body: JSON.stringify({
        refreshCatalog: false,
        localOnly: true,
        rerun: true,
        force: false,
      }) }),
    );
  });
});
