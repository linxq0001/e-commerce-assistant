import { afterEach, expect, test, vi } from "vitest";
import { createCollectionServiceClient } from "../src/collection-service-client.js";

afterEach(() => vi.unstubAllGlobals());

test("routes bulk lookups to the configured read service and keeps other requests on the collection service", async () => {
  const fetchMock = vi.fn(async (url: string) => {
    if (url.endsWith("/lookup")) return Response.json({ items: [{ batchId: "a", status: "succeeded", items: [] }] });
    return Response.json({ batchId: "a", status: "succeeded", items: [] });
  });
  vi.stubGlobal("fetch", fetchMock);
  const client = createCollectionServiceClient({
    baseUrl: "http://collection", batchLookupBaseUrl: "http://collection-read/", token: "token",
  });
  expect(await client.getBatches?.(["a"])).toMatchObject([{ batchId: "a" }]);
  await client.getBatch("a");
  expect(fetchMock.mock.calls[0]?.[0]).toBe("http://collection-read/v1/collection-batches/lookup");
  expect(fetchMock.mock.calls[1]?.[0]).toBe("http://collection/v1/collection-batches/a");
});
