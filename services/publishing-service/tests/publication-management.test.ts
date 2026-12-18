import { describe, expect, test } from "vitest";
import { managementPage } from "../src/publication-management.js";

const now = new Date("2026-12-15T00:00:00Z");
const old = {
  created: "2026-12-01T00:00:00Z", product: "M59", store: "1", id: "old",
  status: "failed", step: null, stage: null, control: "active", archived: null,
  manual: 0, enabled: 1, ready: 0,
};
const success = { ...old, id: "new", created: now.toISOString(), status: "published" };

describe("发布管理", () => {
  test.each(["products", "records"])("%s 已拒绝上新只计入已结束", view => {
    const rows = [{ ...success, status: "platform_processing", stage: "rejected" }];
    const ended = managementPage(rows, new URLSearchParams({ view, tab: "ended" }), now);
    expect(ended.counts).toEqual({ all: 1, attention: 0, active: 0, done: 0, ended: 1 });
    expect(ended.items).toEqual([{ id: "new", bucket: "ended", attention: false }]);
    expect(managementPage(rows, new URLSearchParams({ view, tab: "attention" }), now).items).toEqual([]);
  });

  test("同店重发成功后历史失败退出待处理，其他店铺仍置顶", () => {
    const rows = [success, old, { ...old, id: "other", store: "2" }];
    const products = managementPage(rows, new URLSearchParams("view=products"), now);
    expect(products.total).toBe(1);
    expect(products.items.map(item => item.id)).toEqual(["other", "new"]);
    const records = managementPage(rows, new URLSearchParams("view=records&result=failed"), now);
    expect(records.counts).toMatchObject({ all: 2, ended: 2, attention: 1 });
    expect(records.items[1]).toMatchObject({ id: "old", attention: false });
    expect(managementPage(rows, new URLSearchParams("view=products&result=failed"), now).items).toHaveLength(1);
  });

  test("近24小时包含旧的未结和待人工上架，排除归档及旧成功", () => {
    const rows = [success, { ...old, store: "2", id: "closed", status: "published" },
      { ...old, store: "3", id: "active", status: "queued" },
      { ...old, store: "4", id: "manual", status: "published", stage: "ready_to_list", manual: 1 },
      { ...old, store: "5", id: "archive", archived: now.toISOString() }];
    const result = managementPage(rows, new URLSearchParams("view=products"), now);
    expect(result.items.map(item => item.id)).toEqual(["manual", "new", "active"]);
    expect(result.counts).toEqual({ all: 1, active: 1, attention: 1, done: 1, ended: 0 });
  });

  test("先按商品分组再分页，超过原500条上限也不拆分同款", () => {
    const rows = Array.from({ length: 525 }, (_, i) => ({
      ...success, product: String(i % 21), id: String(i), store: String(i),
    }));
    const page = managementPage(rows, new URLSearchParams("view=products&page=2"), now);
    expect(page.total).toBe(21);
    expect(page.items).toHaveLength(25);
    expect(page.items.at(-1)?.id).toBe("524");
  });
});
