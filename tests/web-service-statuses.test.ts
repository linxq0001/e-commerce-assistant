import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, test } from "vitest";
import { ServiceOverview } from "../apps/web/src/components/service-overview.js";
import { loadServiceStatuses } from "../apps/web/src/lib/service-statuses.js";
import { createCollectionService } from "../services/collection-service/src/service.js";
import { close, listen } from "./support/http-service.js";

const resources: Array<{ close: () => Promise<void> }> = [];

afterEach(async () => {
  await Promise.all(resources.splice(0).map((resource) => resource.close()));
});

describe("service status loading", () => {
  test("keeps the available service usable when the other service is offline", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "web-status-test-"));
    const service = await createCollectionService({
      dataDir,
      token: "collection-secret",
    });
    const collectionUrl = await listen(service.server);
    resources.push({
      close: async () => {
        await close(service.server);
        await service.close();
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
    expect(statuses.store.status).toBe("unavailable");
    expect(statuses.settlement.status).toBe("unavailable");
    expect(statuses.maintenance.status).toBe("unavailable");
    expect(statuses.logistics.status).toBe("unavailable");

    const html = renderToStaticMarkup(
      ServiceOverview({
        collection: statuses.collection,
        publishing: statuses.publishing,
        store: statuses.store,
        settlement: statuses.settlement,
        maintenance: statuses.maintenance,
        logistics: statuses.logistics,
      }),
    );
    expect(html).not.toContain("collection-secret");
    expect(html).not.toContain("publishing-secret");
  });
});
