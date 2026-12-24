import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test, vi } from "vitest";

const { loadPlatformProduct, loadCollectionProduct } = vi.hoisted(() => ({
  loadPlatformProduct: vi.fn(),
  loadCollectionProduct: vi.fn(),
}));

vi.mock("@/lib/publishing-service-client", () => ({
  loadPlatformProduct,
}));
vi.mock("@/lib/collection-service-client", () => ({ loadCollectionProduct }));

import PlatformDraftEditPage from "../../../src/app/publishing/drafts/[draftId]/page.js";
import { trimSkcImagesToLimit } from "../../../src/components/platform-product-spec-selector.js";
import { draftSections } from "../../../src/lib/draft-sections.js";

describe("platform draft edit page", () => {
  test("opens the category-driven draft form directly from the draft route", async () => {
    loadPlatformProduct.mockResolvedValue({
      platformProductId: "platform-product-1",
      sourceProductId: "source-product-1",
      platform: "shein-us-marketplace",
      content: {
        title: { value: "Women Mary Jane Shoes" },
        categoryId: "women-shoes",
        skus: [{ sourceSkuId: "sku-36", name: "36", enabled: true, inventory: 0, price: { amount: "99", confirmed: true } }],
        mediaClassification: { status: "ready", colorAxisCode: "color", version: 1 },
        media: [
          { sourceResourceId: "black-image", colorValueId: "black" },
          { sourceResourceId: "black-main", colorValueId: "black" },
          { sourceResourceId: "black-detail", colorValueId: "black" },
        ],
      },
    });
    loadCollectionProduct.mockResolvedValue({ product: {
      sourceProductId: "source-product-1",
      source: { platform: "1688", productId: "1067223815879", sourceCategory: { name: "乐福鞋", path: ["乐福鞋"] } },
      title: { text: "女鞋" },
      package: { weightGrams: 620, dimensionsCm: { length: 30, width: 20, height: 12 }, volumeCubicCm: 7200 },
      attributes: [
        { name: "鞋面材质", value: "PU" },
        { name: "货号", value: "M59-82" },
      ],
      resources: [
        { resourceId: "black-image", kind: "image", role: "sku", skcId: "black", resourceRef: "sku/black.jpg" },
        { resourceId: "black-main", kind: "image", role: "main", skcId: null, resourceRef: "main/black.jpg" },
        { resourceId: "black-detail", kind: "image", role: "detail", skcId: null, resourceRef: "detail/black.jpg" },
      ],
      variants: {
        axes: [
          { code: "color", name: "颜色", values: [{ valueId: "black", label: "黑色" }] },
          { code: "size", name: "尺码", values: [{ valueId: "36", label: "36" }] },
        ],
        skus: [{
          sourceSkuId: "sku-36",
          selections: [
            { axisCode: "color", valueId: "black" },
            { axisCode: "size", valueId: "36" },
          ],
        }],
      },
    } });
    const html = renderToStaticMarkup(await PlatformDraftEditPage({
      params: Promise.resolve({ draftId: "platform-product-1" }),
    }));

    expect(loadPlatformProduct).toHaveBeenCalledWith("platform-product-1");
    expect(loadCollectionProduct).toHaveBeenCalledWith("source-product-1");
    expect(html).toContain("完善发布草稿");
    expect(html).toContain("SHEIN 发布信息");
    expect(html).toContain("商品货号");
    expect(html).toContain('name="productCode" value="1067223815879"');
    expect(html).toContain("商品标题（英语 · 旧模式）");
    expect(html).toContain("Women Mary Jane Shoes");
    expect(html).toContain("SHEIN 末级类目");
    expect(html).toContain("商品属性");
    expect(html).toContain('<section id="pricing"');
    expect(html).toContain('href="#pricing"');
    expect(html).toContain("售价与库存");
    expect(html).toMatch(/name="unifiedPrice"[^>]*value="99"/);
    expect(html).toMatch(/name="unifiedInventory"[^>]*value="0"/);
    expect(html).toContain("1688 类目 乐福鞋");
    expect(html).toContain("1688 对照 (1)");
    // 完整 1688 来源参数收进右侧滑出抽屉，底部不再重复渲染第 07 节「来源证据」。
    expect(html).not.toContain('<section id="source"');
    expect(html).toContain("包装信息");
    expect(html).toContain("含包装重量");
    expect(html).toContain('name="packageWeight"');
    expect(html).toContain('value="620"');
    expect(html).toContain("30 × 20 × 12 cm");
    expect(html).toContain("7200 cm³");
    expect(html).not.toContain("系统默认");
    expect(html).not.toContain("重量(g)");
    expect(html).not.toContain("参考店铺");
    expect(html).toContain("相同末级类目共用同一套属性");
    expect(html).toContain("读取 SHEIN 类目字段");
    expect(html).toContain("SKC 对应图片");
    expect(html).toContain("重新识别分色");
    expect(html).toContain("主规格图");
    expect(html).toContain("细节图");
    expect(html).toContain("移除不需要的图片");
    expect(html).toContain("按住图片拖到目标位置即可排序");
    expect(html).toContain("黑色");
    expect(html).toContain('aria-label="反选 颜色"');
    expect(html).toContain('aria-label="反选 尺码"');
    expect(html).toContain("/api/collection/shared-products/source-product-1/assets?ref=sku%2Fblack.jpg");
    expect(html).toContain("/api/collection/shared-products/source-product-1/assets?ref=main%2Fblack.jpg");
    expect(html).toContain("/api/collection/shared-products/source-product-1/assets?ref=detail%2Fblack.jpg");
    expect(html).toContain("共 3 张");
    expect(html).toContain('aria-label="移除 黑色 图片 1"');
    expect(html).toContain("⠿ 按住拖动");
    expect(html).toContain('draggable="true"');
    expect(html).toContain('data-skc-id="black"');
    expect(html).not.toContain('aria-label="后移 黑色 图片 1"');
    expect(html).toContain('name="mediaSelectionJson"');
    expect(html).toContain('noValidate=""');
    expect(html).toContain("xl:grid-cols-6");
    expect(html).toContain("aspect-square w-full object-cover");
    expect(html).not.toContain("aspect-square size-full object-cover");
    expect(html).toContain('&quot;sourceResourceId&quot;:&quot;black-image&quot;');
    expect(html).not.toContain("统一售价与发布库存");
    expect(html).not.toContain("发货地");
    expect(html).not.toContain(">仓库<");
    expect(html).not.toContain(">币种<");
    expect(html).not.toContain("物流模板");
    expect(html).not.toContain("服务模板");
    expect(html).toContain('name="returnPath" value="/publishing/drafts/platform-product-1"');
  });

  test("orders the draft the way the SHEIN form does and links every section", async () => {
    loadPlatformProduct.mockResolvedValue({
      platformProductId: "platform-product-1",
      sourceProductId: "source-product-1",
      platform: "shein-us-marketplace",
      version: 4,
      revisionCreatedAt: "2026-09-13T02:30:00.000Z",
      content: {
        title: { value: "Women Mary Jane Shoes" },
        categoryId: "women-shoes",
        package: undefined,
        skus: [{ sourceSkuId: "sku-36", name: "36", enabled: true }],
        media: [{ sourceResourceId: "black-image", colorValueId: "black" }],
      },
    });
    loadCollectionProduct.mockResolvedValue({ product: {
      sourceProductId: "source-product-1",
      source: { platform: "1688", productId: "1067223815879" },
      title: { text: "女鞋" },
      attributes: [],
      resources: [{
        resourceId: "black-image",
        kind: "image",
        role: "sku",
        skcId: "black",
        resourceRef: "sku/black.jpg",
      }],
      variants: { axes: [], skus: [] },
    } });

    const html = renderToStaticMarkup(await PlatformDraftEditPage({
      params: Promise.resolve({ draftId: "platform-product-1" }),
    }));

    // 章节顺序与 SHEIN 发布表单规格一致：基础信息 → 商品属性 → 规格信息 → 媒体信息 → 包装信息。
    const positions = draftSections.map(({ id }) => html.indexOf(`<section id="${id}"`));
    expect(positions.every((position) => position >= 0)).toBe(true);
    expect(positions).toEqual([...positions].sort((left, right) => left - right));
    for (const { id } of draftSections) expect(html).toContain(`href="#${id}"`);

    // 长表单要能随时保存：表单有稳定 id，保存按钮在吸底操作条里。
    expect(html).toContain('id="platform-draft-form"');
    expect(html).toContain("sticky bottom-0");
    expect(html).toContain("保存发布草稿");
    expect(html).toContain("草稿版本");
  });

  test("fills the missing packaging sizes with editable defaults", async () => {
    loadPlatformProduct.mockResolvedValue({
      platformProductId: "platform-product-2",
      sourceProductId: "source-product-2",
      platform: "shein-us-marketplace",
      content: { title: { value: "Women Loafers" }, skus: [] },
    });
    loadCollectionProduct.mockResolvedValue({ product: {
      sourceProductId: "source-product-2",
      source: { platform: "1688", productId: "1067223815880" },
      title: { text: "女鞋" },
      attributes: [{ name: "货号", value: "M59-83" }],
      resources: [],
      variants: { axes: [], skus: [] },
    } });

    const html = renderToStaticMarkup(await PlatformDraftEditPage({
      params: Promise.resolve({ draftId: "platform-product-2" }),
    }));

    expect(html).toContain("包装信息");
    expect(html).toContain("25 × 15 × 10 cm");
    expect(html).toContain("3750 cm³");
    expect(html).toContain('name="packageWeight"');
    expect(html).toContain('value="500"');
    expect(html).toContain("系统默认");
    expect(html).not.toContain("采集商品没有可用的包装参数");
    // 保存时把默认长宽高一起带上，来源标成系统默认。
    expect(html).toContain('name="packageLength" value="25"');
    expect(html).toContain('name="packageDimensionsSource" value="generated"');
  });

  test("shows the packaging values stored on the draft instead of the collected fallback", async () => {
    loadPlatformProduct.mockResolvedValue({
      platformProductId: "platform-product-3",
      sourceProductId: "source-product-3",
      platform: "shein-us-marketplace",
      content: {
        title: { value: "Women Loafers" },
        skus: [],
        package: {
          weightGrams: 600,
          weightSource: "manual",
          dimensionsCm: { length: 28, width: 18, height: 11 },
          dimensionsSource: "collected_product",
          volumeCubicCm: 5544,
        },
      },
    });
    loadCollectionProduct.mockResolvedValue({ product: {
      sourceProductId: "source-product-3",
      source: { platform: "1688", productId: "1067223815881" },
      title: { text: "女鞋" },
      attributes: [],
      resources: [],
      variants: { axes: [], skus: [] },
    } });

    const html = renderToStaticMarkup(await PlatformDraftEditPage({
      params: Promise.resolve({ draftId: "platform-product-3" }),
    }));

    expect(html).toContain("28 × 18 × 11 cm");
    expect(html).toContain("5544 cm³");
    expect(html).toContain('name="packageWeight" value="600"');
    // 草稿里已有真实数值，不再展示「系统默认」。
    expect(html).not.toContain("系统默认");
  });

  test("falls back to the default price and inventory when the stored SKUs differ", async () => {
    loadPlatformProduct.mockResolvedValue({
      platformProductId: "platform-product-3",
      sourceProductId: "source-product-3",
      platform: "shein-us-marketplace",
      content: {
        title: { value: "Women Loafers" },
        skus: [
          { sourceSkuId: "sku-35", name: "35", enabled: true, inventory: 133, price: null },
          { sourceSkuId: "sku-36", name: "36", enabled: true, inventory: 237, price: null },
        ],
      },
    });
    loadCollectionProduct.mockResolvedValue({ product: {
      sourceProductId: "source-product-3",
      source: { platform: "1688", productId: "1067223815881" },
      title: { text: "女鞋" },
      attributes: [],
      resources: [],
      variants: { axes: [], skus: [] },
    } });

    const html = renderToStaticMarkup(await PlatformDraftEditPage({
      params: Promise.resolve({ draftId: "platform-product-3" }),
    }));

    expect(html).toMatch(/name="unifiedPrice"[^>]*value="99"/);
    expect(html).toMatch(/name="unifiedInventory"[^>]*value="0"/);
  });

  test("keeps one stored price and inventory when every SKU already agrees", async () => {
    loadPlatformProduct.mockResolvedValue({
      platformProductId: "platform-product-4",
      sourceProductId: "source-product-4",
      platform: "shein-us-marketplace",
      content: {
        title: { value: "Women Loafers" },
        skus: [
          { sourceSkuId: "sku-35", name: "35", enabled: true, inventory: 12, price: { amount: "88.50", confirmed: true } },
          { sourceSkuId: "sku-36", name: "36", enabled: true, inventory: 12, price: { amount: "88.50", confirmed: true } },
        ],
      },
    });
    loadCollectionProduct.mockResolvedValue({ product: {
      sourceProductId: "source-product-4",
      source: { platform: "1688", productId: "1067223815882" },
      title: { text: "女鞋" },
      attributes: [],
      resources: [],
      variants: { axes: [], skus: [] },
    } });

    const html = renderToStaticMarkup(await PlatformDraftEditPage({
      params: Promise.resolve({ draftId: "platform-product-4" }),
    }));

    expect(html).toContain('value="88.50"');
    expect(html).toMatch(/name="unifiedPrice"[^>]*value="88\.50"/);
    expect(html).toMatch(/name="unifiedInventory"[^>]*value="12"/);
  });

  test("renders English copy actions, empty color SKC upload targets, and manual detail images", async () => {
    loadPlatformProduct.mockResolvedValue({
      platformProductId: "platform-product-5",
      sourceProductId: "source-product-5",
      platform: "shein-us-marketplace",
      copyGeneration: { status: "failed", reason: "draft_copy_ai_unavailable" },
      content: {
        title: { value: "女鞋", source: "collected_product" },
        skus: [],
        media: [
          { sourceResourceId: "manual-detail:img-1", sourceRole: "detail", colorValueId: "white" },
        ],
      },
    });
    loadCollectionProduct.mockResolvedValue({ product: {
      sourceProductId: "source-product-5",
      source: { platform: "1688", productId: "1067223815883" },
      title: { text: "女鞋" },
      attributes: [],
      resources: [],
      variants: {
        axes: [
          {
            code: "color",
            name: "颜色",
            values: [
              { valueId: "white", label: "白色" },
              { valueId: "pink", label: "粉色" },
            ],
          },
        ],
        skus: [],
      },
    } });

    const html = renderToStaticMarkup(await PlatformDraftEditPage({
      params: Promise.resolve({ draftId: "platform-product-5" }),
    }));

    expect(html).toContain("文案生成失败（未配置文案 AI 密钥）");
    expect(html).toContain("重新生成标题和描述");
    expect(html).toContain("/api/publishing/platform-drafts/platform-product-5/media/manual-detail%3Aimg-1");
    expect(html).toContain("本地上传");
    expect(html).toContain('aria-label="为 白色 上传详情图"');
    expect(html).toContain('aria-label="为 粉色 上传详情图"');
    expect(html).toContain("当前颜色暂无详情图，可点击右上角“上传详情图”添加本地图片。");
  });

  test("renders the two-column workspace with sticky left chapter rail, product identity thumbnail, single-line category control, purchase price reference, editable package sizes, and generated media previews", async () => {
    loadPlatformProduct.mockResolvedValue({
      platformProductId: "platform-product-6",
      revisionId: "rev-6",
      sourceProductId: "source-product-6",
      platform: "shein-us-marketplace",
      content: {
        title: { value: "Women Flat Loafers", source: "manual" },
        description: { value: "Comfortable loafers.", source: "manual" },
        visualStyleTags: {
          briefVersion: "visual-brief-v2",
          productPositioning: "minimalist square-toe loafers",
          tags: ["square toe"],
          misleadingSourceTerms: ["新款"],
          extractedAt: "2026-12-08T10:00:00.000Z",
          model: "Qwen/Qwen3-VL-8B-Instruct",
        },
        categoryId: "1881",
        categoryResolution: {
          confidence: "high",
          selectedCategoryId: "1881",
          candidates: [{ categoryId: "1881", label: "女士平底单鞋", path: ["女鞋", "乐福鞋", "女士平底单鞋"], reason: "match" }],
        },
        skus: [{ sourceSkuId: "sku-36", name: "36", enabled: true, inventory: 5, price: { amount: "29.99", confirmed: true } }],
        mediaClassification: { status: "ready", colorAxisCode: "color", version: 1 },
        media: [
          { sourceResourceId: "white-1", colorValueId: "white" },
          { sourceResourceId: "white-2", colorValueId: "white" },
        ],
        generatedSkcMedia: {
          version: 1,
          colors: [{
            colorValueId: "white",
            square: { assetRef: "/tmp/square.jpg", width: 800, height: 800 },
            swatch: { assetRef: "/tmp/swatch.jpg", width: 80, height: 80, color: "#f5f5f5" },
          }],
        },
      },
    });
    loadCollectionProduct.mockResolvedValue({ product: {
      sourceProductId: "source-product-6",
      source: { platform: "1688", productId: "1067223815884", sourceCategory: { name: "乐福鞋", path: ["女鞋", "乐福鞋"] } },
      title: { text: "新款韩版女士平底乐福鞋" },
      purchasePrice: { money: { amount: "38.00", currency: "CNY" } },
      attributes: [{ name: "鞋面材质", value: "超纤皮" }],
      resources: [
        { resourceId: "white-1", kind: "image", role: "sku", skcId: "white", resourceRef: "sku/white-1.jpg" },
        { resourceId: "white-2", kind: "image", role: "detail", skcId: "white", resourceRef: "detail/white-2.jpg" },
      ],
      variants: {
        axes: [{ code: "color", name: "颜色", values: [{ valueId: "white", label: "白色" }] }],
        skus: [{ sourceSkuId: "sku-36", selections: [{ axisCode: "color", valueId: "white" }] }],
      },
    } });

    const html = renderToStaticMarkup(await PlatformDraftEditPage({
      params: Promise.resolve({ draftId: "platform-product-6" }),
    }));

    expect(html).not.toContain("<aside");
    expect(html).toContain("lg:grid-cols-[220px_minmax(0,1fr)]");
    expect(html).toMatch(/<img[^>]*src="\/api\/collection\/shared-products\/source-product-6\/assets\?ref=sku%2Fwhite-1\.jpg"[^>]*class="size-16 /);
    expect(html).toContain('aria-label="草稿章节"');
    expect(html).toContain("1688 对照 (1)");
    expect(html).toContain("1 项待办");
    expect(html).toContain("读取类目字段");
    expect(html).toContain("女鞋 &gt; 乐福鞋 &gt; 女士平底单鞋");
    expect(html).toContain('name="categoryId"');
    expect(html).toContain("换候选 / 重识别");
    expect(html).toContain("新款韩版女士平底乐福鞋");
    expect(html).toContain("CNY 38.00");
    expect(html).toContain("18 / 150 字");
    expect(html).toContain("主规格图 · 1");
    expect(html).toContain("细节图 · 2");
    expect(html).toContain("/api/publishing/platform-drafts/platform-product-6/generated-media?colorValueId=white&amp;slot=square");
    expect(html).toContain("/api/publishing/platform-drafts/platform-product-6/generated-media?colorValueId=white&amp;slot=swatch");
    expect(html).toContain('name="packageWidth" value="15"');
    expect(html).toContain('name="packageHeight" value="10"');
    expect(html).toContain("视觉买手定位：");
    expect(html).toContain("minimalist square-toe loafers");
    expect(html).toContain("已忽略 1688 冲突词：");
    expect(html).toContain("发布到店铺");
  });

  test("flags SKC color groups exceeding 11 images and offers one-click trimming", async () => {
    const resources = Array.from({ length: 14 }, (_, idx) => ({
      resourceId: `apricot-${idx + 1}`,
      kind: "image",
      role: idx === 0 ? "sku" : "detail",
      skcId: "apricot",
      resourceRef: `detail/apricot-${idx + 1}.jpg`,
    }));
    loadPlatformProduct.mockResolvedValue({
      platformProductId: "platform-product-14",
      sourceProductId: "source-product-14",
      platform: "shein-us-marketplace",
      revisionId: "rev-14",
      version: 1,
      content: {
        title: { value: "Women Ballet Flats" },
        description: { value: "Soft flats" },
        categoryId: "1881",
        dynamicFields: { brand: { value: "no-brand" } },
        skus: [{ sourceSkuId: "sku-36", name: "36", enabled: true, inventory: 10, price: { amount: "29.99", confirmed: true } }],
        mediaClassification: { status: "ready", colorAxisCode: "color", version: 1 },
        media: resources.map((item) => ({ sourceResourceId: item.resourceId, colorValueId: "apricot" })),
      },
    });
    loadCollectionProduct.mockResolvedValue({
      product: {
        sourceProductId: "source-product-14",
        source: { platform: "1688", productId: "1067223815999" },
        title: { text: "杏色芭蕾平底鞋" },
        attributes: [],
        resources,
        variants: {
          axes: [{ code: "color", name: "颜色", values: [{ valueId: "apricot", label: "杏色" }] }],
          skus: [{ sourceSkuId: "sku-36", selections: [{ axisCode: "color", valueId: "apricot" }] }],
        },
      },
    });

    const html = renderToStaticMarkup(await PlatformDraftEditPage({
      params: Promise.resolve({ draftId: "platform-product-14" }),
    }));
    expect(html).toContain("共 14 张");
    expect(html).toContain("超出 11 张上限（多 3 张，无法发布）");
    expect(html).toContain("保留前 8 张（含 3 垫图）");
    expect(html).toContain("保留前 11 张");
    expect(html).toContain("每个颜色固定占用 3 个图位，原图建议保留前 8 张（合计最多 11 张）");
    expect(html).toContain("每个启用颜色最多保留 11 张图");

    const trimmedTo8 = trimSkcImagesToLimit([
      {
        skcId: "apricot",
        label: "杏色",
        images: resources.map((item) => ({ sourceResourceId: item.resourceId, src: item.resourceRef })),
      },
    ], "apricot", 8);
    expect(trimmedTo8[0]?.images).toHaveLength(8);
    expect(trimmedTo8[0]?.images.at(-1)?.sourceResourceId).toBe("apricot-8");

    const trimmedTo11 = trimSkcImagesToLimit([
      {
        skcId: "apricot",
        label: "杏色",
        images: resources.map((item) => ({ sourceResourceId: item.resourceId, src: item.resourceRef })),
      },
    ], "apricot", 11);
    expect(trimmedTo11[0]?.images).toHaveLength(11);
    expect(trimmedTo11[0]?.images.at(-1)?.sourceResourceId).toBe("apricot-11");
  });
});
