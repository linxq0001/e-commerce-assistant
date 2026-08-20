import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, test } from "vitest";
import { createCollectionService } from "../../../services/collection-service/src/service.js";
import { close, listen } from "../../../tests/support/http-service.js";
import { ServiceOverview } from "../src/components/service-overview.js";
import { loadServiceStatuses } from "../src/lib/service-statuses.js";

const resources: Array<{ close: () => Promise<void> }> = [];

afterEach(async () => {
  await Promise.all(resources.splice(0).map((resource) => resource.close()));
});

describe("service status loading", () => {
  test("keeps the available service usable when the other service is offline", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "web-status-test-"));
    const service = createCollectionService({
      dataDir,
      token: "collection-secret",
    });
    const collectionUrl = await listen(service.server);
    resources.push({
      close: async () => {
        await close(service.server);
        service.close();
        await rm(dataDir, { recursive: true, force: true });
      },
    });

    const statuses = await loadServiceStatuses({
      collection: {
        baseUrl: collectionUrl,
        token: "collection-secret",
      },
      publishing: {
        baseUrl: "http://127.0.0.1:1",
        token: "publishing-secret",
      },
    });

    expect(statuses.collection).toEqual({ status: "available" });
    expect(statuses.publishing).toEqual({
      status: "unavailable",
      reason: "无法连接发布服务，请检查服务是否已启动。",
    });

    const html = renderToStaticMarkup(
      ServiceOverview({
        collection: statuses.collection,
        publishing: statuses.publishing,
      }),
    );
    expect(html).not.toContain("collection-secret");
    expect(html).not.toContain("publishing-secret");
  });
});
