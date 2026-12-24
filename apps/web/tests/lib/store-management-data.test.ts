import { expect, test, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/publishing-service-client", () => ({
  loadPublishingStoreState: vi.fn().mockResolvedValue({ available: true, stores: [] }),
}));
vi.mock("@/lib/store-service-client", () => ({
  loadBrowserSettings: vi.fn().mockResolvedValue(undefined),
  loadManagedStores: vi.fn().mockResolvedValue({ available: true, stores: [] }),
  loadZiniaoStores: vi.fn(),
}));

import { loadStoreManagementData, loadStoreManagementSnapshot } from "../../src/lib/store-management-data.js";
import { loadZiniaoStores } from "../../src/lib/store-service-client.js";

test("loads core store data independently of the browser-provider lookup", async () => {
  await expect(loadStoreManagementData()).resolves.toEqual({
    available: true,
    publishingAvailable: true,
    stores: [],
  });
  expect(loadZiniaoStores).not.toHaveBeenCalled();

  const ziniao = { available: false, stores: [], diagnostic: "Unavailable" };
  vi.mocked(loadZiniaoStores).mockResolvedValueOnce(ziniao);
  await expect(loadStoreManagementSnapshot()).resolves.toMatchObject({ ziniao });
});
