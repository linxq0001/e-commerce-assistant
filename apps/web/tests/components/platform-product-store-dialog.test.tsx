import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test, vi } from "vitest";
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
import { PlatformProductStoreDialog } from "../../src/components/platform-product-store-dialog.js";

describe("platform product store dialog", () => {
  test("shows a named native dialog with search, existing read-only stores and confirmation", () => {
    const html = renderToStaticMarkup(<PlatformProductStoreDialog platformProductId="p-1" title="Women Boots" stores={[
      { storeId: "store-1", name: "女鞋001", platform: "shein-us-marketplace" },
      { storeId: "store-2", name: "女鞋002", platform: "shein-us-marketplace" },
    ]} existingStoreIds={["store-1"]} onClose={() => {}} />);
    expect(html).toContain("<dialog");
    expect(html).toContain("aria-labelledby=");
    expect(html).toContain("garden-store-dialog");
    expect(html).toContain("搜索店铺");
    expect(html).toContain("全选可选店铺");
    expect(html).toMatch(/<input[^>]*disabled=""[^>]*checked=""[^>]*value="store-1"/);
    expect(html).toContain('value="store-2"');
    expect(html).toContain("已添加");
    expect(html).toContain("不会立即上架商品");
    expect(html).toContain("类目设置（可选）");
    expect(html).toContain("新增选择 0 家店铺");
    expect(html).toMatch(/<button[^>]*type="submit"[^>]*disabled=""[^>]*>确定/);
    expect(html).not.toContain("441");
    expect(html).not.toContain("半托管");
  });

  test("provides a store-management link when there are no eligible stores", () => {
    const html = renderToStaticMarkup(<PlatformProductStoreDialog platformProductId="p-1" title="Women Boots" stores={[]} existingStoreIds={[]} onClose={() => {}} />);
    expect(html).toContain("当前平台还没有店铺");
    expect(html).toContain('href="/stores"');
    expect(html).toContain("取消");
  });
});
