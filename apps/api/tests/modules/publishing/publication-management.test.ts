import { describe, expect, test } from "vitest";
import { managementPage } from "../../../src/modules/publishing/publication-management.js";

function makeRows(count: number) {
  return Array.from({ length: count }, (_, index) => {
    const id = String(index + 1).padStart(2, "0");
    return {
      id: `attempt-${id}`,
      created: "2026-12-26T12:00:00.000Z",
      status: "published",
      stage: "listed",
      store: "store-1",
      product: `code:P-${id}`,
      archived: null,
      step: null,
      control: "active",
      manual: 0,
      enabled: 1,
      ready: 0,
    };
  });
}

describe("managementPage", () => {
  const now = new Date("2026-12-26T16:00:00.000Z");

  test("defaults to 20 items per page", () => {
    const result = managementPage(makeRows(25), new URLSearchParams("view=products"), now);
    expect(result.page).toBe(1);
    expect(result.pageSize).toBe(20);
    expect(result.total).toBe(25);
    expect(result.items).toHaveLength(20);
    expect(result.hasMore).toBe(true);
  });

  test("respects limit query param and computes pagination metadata", () => {
    const page1 = managementPage(makeRows(25), new URLSearchParams("view=records&limit=10&page=1"), now);
    expect(page1.pageSize).toBe(10);
    expect(page1.items).toHaveLength(10);
    expect(page1.hasMore).toBe(true);

    const page3 = managementPage(makeRows(25), new URLSearchParams("view=records&limit=10&page=3"), now);
    expect(page3.page).toBe(3);
    expect(page3.pageSize).toBe(10);
    expect(page3.items).toHaveLength(5);
    expect(page3.hasMore).toBe(false);
  });

  test("clamps out-of-bounds limit values and falls back for invalid limit", () => {
    const tooLarge = managementPage(makeRows(5), new URLSearchParams("view=records&limit=999"), now);
    expect(tooLarge.pageSize).toBe(200);

    const invalid = managementPage(makeRows(5), new URLSearchParams("view=records&limit=0"), now);
    expect(invalid.pageSize).toBe(20);
  });

  test("counts and filters ready_to_list tab including stock-hold rows", () => {
    const rows = [
      {
        id: "ready-1",
        created: "2026-12-26T12:00:00.000Z",
        status: "published",
        stage: "ready_to_list",
        store: "store-1",
        product: "code:P-1",
        archived: null,
        step: null,
        control: "active",
        manual: 1,
        enabled: 1,
        ready: 1,
      },
      {
        id: "stock-hold-1",
        created: "2026-12-26T12:05:00.000Z",
        status: "published",
        stage: "stock",
        store: "store-1",
        product: "code:P-2",
        archived: null,
        step: null,
        control: "active",
        manual: 1,
        enabled: 1,
        ready: 1,
      },
      {
        id: "archived-ready-1",
        created: "2026-12-26T12:06:00.000Z",
        status: "published",
        stage: "stock",
        store: "store-1",
        product: "code:P-3",
        archived: "2026-12-26T12:10:00.000Z",
        step: null,
        control: "active",
        manual: 1,
        enabled: 1,
        ready: 1,
      },
      {
        id: "listed-1",
        created: "2026-12-26T12:07:00.000Z",
        status: "published",
        stage: "listed",
        store: "store-1",
        product: "code:P-4",
        archived: null,
        step: null,
        control: "active",
        manual: 0,
        enabled: 1,
        ready: 0,
      },
    ];
    const all = managementPage(rows, new URLSearchParams("view=records&range=all"), now);
    expect(all.counts.ready_to_list).toBe(2);

    const readyTab = managementPage(rows, new URLSearchParams("view=records&range=all&tab=ready_to_list"), now);
    expect(readyTab.items.map((item) => item.id)).toEqual(["ready-1", "stock-hold-1"]);
  });
});
