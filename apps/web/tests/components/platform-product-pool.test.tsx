import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test } from "vitest";
import { vi } from "vitest";

// 文案状态组件用 next/navigation 的 router.refresh 刷新草稿列表。
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => undefined }) }));
import {
  PlatformProductClaimForm,
  PlatformProductClaimTrigger,
  PlatformProductPublishDialog,
  PublicationResultBanner,
  PlatformProductPool,
} from "../../src/components/platform-product-pool.js";
import { countDraftSkcs, formatStorePublishQuota, isStoreQuotaInsufficient } from "../../src/components/store-publish-quotas.js";
import {
  PlatformProductSpecSelector,
  buildAxisValueSelection,
  enabledSkuIdsFromAxisSelection,
  invertAxisValueSelection,
  removeSkcImage,
  reorderSkcImage,
  type SkcImageGroup,
} from "../../src/components/platform-product-spec-selector.js";

describe("platform product pool", () => {
  test("没有任务启动时只显示警告，成功后才显示查看进度", () => {
    const failed = renderToStaticMarkup(<PublicationResultBanner succeeded={0} />);
    expect(failed).toContain("未创建发布任务");
    expect(failed).not.toContain("查看进度");
    expect(failed).not.toContain("已启动 0");
    expect(renderToStaticMarkup(<PublicationResultBanner succeeded={1} />)).toContain("查看进度");
  });

  const product = {
    platformProductId: "platform-product-1",
    sourceProductId: "source-product-1",
    platform: "shein-us-marketplace",
    version: 3,
    revisionCreatedAt: "2026-09-08T02:30:00.000Z",
    content: {
      sourceTitle: "珍珠蝴蝶结项链",
      title: { value: "Pearl Bow Necklace" },
      description: { value: "A delicate necklace." },
      media: [{ sourceAssetRef: "main/01.jpg" }],
      skus: [
        { sourceSkuId: "sku-white", name: "White", enabled: true, inventory: 150, price: null },
        { sourceSkuId: "sku-gold", name: "Gold", enabled: false, inventory: 150, price: null },
      ],
    },
    sourceProduct: {
      title: { text: "珍珠蝴蝶结项链" },
      source: {
        platform: "1688",
        productId: "1688-1",
        canonicalUrl: "https://detail.1688.com/offer/1688-1.html",
        sourceCategory: { name: "项链", path: ["饰品", "项链"] },
      },
      purchasePrice: { money: { amount: "19.8", currency: "CNY" } },
      resources: [
        { kind: "image" as const, resourceRef: "main/01.jpg", role: "main" as const },
        { kind: "video" as const, resourceRef: "video/01.mp4", role: null },
      ],
      variants: {
        axes: [{
          code: "color",
          name: "颜色",
          values: [
            { valueId: "white", label: "米白" },
            { valueId: "gold", label: "金色" },
          ],
        }],
        skus: [
          { sourceSkuId: "sku-white", selections: [{ axisCode: "color", valueId: "white" }] },
          { sourceSkuId: "sku-gold", selections: [{ axisCode: "color", valueId: "gold" }] },
        ],
      },
    },
  };
  const stores = [{
    storeId: "store-1",
    name: "SHEIN 美国店",
    platform: "shein-us-marketplace",
    connectionStatus: "connected",
  }];

  test("removes and reorders selected SKC images without allowing an empty color group", () => {
    const groups: SkcImageGroup[] = [{
      skcId: "black",
      label: "黑色",
      images: [
        { sourceResourceId: "black-sku", src: "/black-sku.jpg" },
        { sourceResourceId: "black-detail", src: "/black-detail.jpg" },
        { sourceResourceId: "black-side", src: "/black-side.jpg" },
      ],
    }];

    const reordered = reorderSkcImage(groups, "black", 2, 0);
    expect(reordered[0]?.images.map((image) => image.sourceResourceId)).toEqual([
      "black-side", "black-sku", "black-detail",
    ]);

    const oneLeft = removeSkcImage(removeSkcImage(reordered, "black", "black-sku"), "black", "black-detail");
    expect(oneLeft[0]?.images.map((image) => image.sourceResourceId)).toEqual(["black-side"]);
    expect(removeSkcImage(oneLeft, "black", "black-side")).toBe(oneLeft);
  });

  test("preserves sparse SKU combinations when editing only the title", () => {
    const variants = {
      axes: [
        { code: "color", name: "颜色", values: [{ valueId: "black", label: "黑" }, { valueId: "white", label: "白" }] },
        { code: "size", name: "尺码", values: [{ valueId: "36", label: "36" }, { valueId: "37", label: "37" }] },
      ],
      skus: ["black", "white"].flatMap((color) => ["36", "37"].map((size) => ({
        sourceSkuId: color + size,
        selections: [{ axisCode: "color", valueId: color }, { axisCode: "size", valueId: size }],
      }))),
    };
    const skus = variants.skus.map(({ sourceSkuId }) => ({
      sourceSkuId, name: sourceSkuId, enabled: ["black36", "white37"].includes(sourceSkuId),
    }));
    const html = renderToStaticMarkup(<PlatformProductSpecSelector
      platformProduct={{ ...product, content: { ...product.content, title: { value: "New title" }, skus } }}
      variants={variants}
      returnPath="/publishing/drafts"
    />);
    expect([...html.matchAll(/name="enabledSkuId" value="([^"]+)"/g)].map((match) => match[1]))
      .toEqual(["black36", "white37"]);
  });

  test("inverts one specification axis without clearing another axis", () => {
    const variants = {
      axes: [
        { code: "color", values: [{ valueId: "black", label: "黑色" }, { valueId: "brown", label: "棕色" }] },
        { code: "size", values: [{ valueId: "36", label: "36" }, { valueId: "37", label: "37" }] },
      ],
      skus: [
        ["black", "36"], ["black", "37"], ["brown", "36"], ["brown", "37"],
      ].map(([color, size]) => ({
        sourceSkuId: `sku-${color}-${size}`,
        selections: [
          { axisCode: "color", valueId: color! },
          { axisCode: "size", valueId: size! },
        ],
      })),
    };
    const availableSkuIds = new Set(variants.skus.map((sku) => sku.sourceSkuId));
    const selected = buildAxisValueSelection(variants, availableSkuIds);

    const inverted = invertAxisValueSelection(selected, variants, "color");

    expect([...(inverted.size ?? [])]).toEqual(["36", "37"]);
    expect(inverted.color?.size).toBe(0);
    expect(enabledSkuIdsFromAxisSelection(variants, inverted, availableSkuIds).size).toBe(0);
  });

  test("shows claimed products as paginated garden rows", () => {
    const html = renderToStaticMarkup(<PlatformProductPool
      products={Array.from({ length: 21 }, (_, index) => ({
        ...product,
        platformProductId: `platform-product-${index + 1}`,
        sourceProductId: `source-product-${index + 1}`,
      }))}
      stores={stores}
      selectedPlatform="shein-us-marketplace"
    />);

    expect(html).toContain("发布草稿");
    expect(html).toContain('<table aria-label="发布草稿列表"');
    expect(html).toContain("Pearl Bow Necklace");
    expect(html).not.toContain("来源标题：");
    expect(html).not.toContain("珍珠蝴蝶结项链");
    expect(html).not.toContain(">编辑</a>");
    expect(html).toContain('href="https://detail.1688.com/offer/1688-1.html"');
    expect(html).toContain('title="来源货号 1688-1"');
    expect(html).toContain(">1688-1</span>");
    expect(html).toContain('aria-label="删除发布草稿 Pearl Bow Necklace"');
    expect(html).not.toContain('/platform-product-1/delete" method="post"');
    expect(html).toContain('href="/publishing/drafts/platform-product-1"');
    expect(html).toContain(">完善草稿</a>");
    expect(html).toContain("/api/collection/shared-products/source-product-1/assets?ref=main%2F01.jpg");
    expect(html).toContain('aria-label="草稿状态筛选"');
    expect(html).toContain("全部草稿");
    expect(html).toContain("第 1 / 2 页，共 21 件");
    expect(html).not.toContain("source-product-21");
    expect(html).toContain('<option value="20" selected="">20 条 / 页</option>');
  });

  test("shows the final automatic category resolution with confidence and editable ID without cluttering with alternatives", () => {
    const html = renderToStaticMarkup(<PlatformProductSpecSelector
      platformProduct={{
        ...product,
        content: {
          ...product.content,
          categoryId: "1881",
          categoryResolution: {
            confidence: "high",
            source: "rules",
            selectedCategoryId: "1881",
            evidence: ["standard-category:women-shoes.loafers", "source-category:乐福鞋"],
            candidates: [
              {
                categoryId: "1881",
                label: "女士乐福鞋",
                path: ["鞋子", "女士鞋子", "女士乐福鞋"],
                reason: "标准类目:乐福鞋 / 来源类目:乐福鞋",
              },
              { categoryId: "1882", label: "女士平底单鞋", path: ["女士平底单鞋"], reason: "标题:单鞋" },
            ],
          },
        },
      }}
      variants={product.sourceProduct.variants}
      returnPath="/collection/products/source-product-1?platformProductId=platform-product-1"
    />);

    expect(html).toContain("SHEIN 末级类目");
    expect(html).toContain("高置信度");
    expect(html).toContain("鞋子 &gt; 女士鞋子 &gt; 女士乐福鞋");
    expect(html).toContain('name="categoryId"');
    expect(html).toContain("换候选 / 重识别");
    expect(html).not.toContain("依据：");
    expect(html).not.toContain("女士平底单鞋");
  });

  test("uses grouped source specification options for claimed products", () => {
    const html = renderToStaticMarkup(<PlatformProductSpecSelector
      platformProduct={product}
      variants={product.sourceProduct.variants}
      returnPath="/collection/products/source-product-1?platformProductId=platform-product-1"
    />);

    expect(html).toContain("规格信息");
    expect(html).toContain("保留需要发布的颜色和尺码");
    expect(html).toContain('aria-label="反选 颜色"');
    expect(html).toContain("米白");
    expect(html).toContain("金色");
    expect(html).toContain('aria-pressed="true"');
    expect(html).toContain('name="skuSourceId" value="sku-white"');
    expect(html).toContain('name="enabledSkuId" value="sku-white"');
    expect(html).toContain("保存发布草稿");
  });

  test("edits shared fields and keeps one unified price and inventory", () => {
    const html = renderToStaticMarkup(<PlatformProductSpecSelector
      platformProduct={{
        ...product,
        content: {
          ...product.content,
          categoryId: "women-shoes",
          dynamicFields: { brand: { value: "no-brand", source: "manual" } },
          defaults: {
            shipFrom: "US", warehouse: "warehouse-1", currency: "USD",
            logisticsTemplate: "logistics-1", serviceTemplate: "service-1",
          },
          skus: [{ sourceSkuId: "sku-white", name: "White", enabled: true, inventory: 120, price: { amount: "19.99", confirmed: true } }],
        },
      }}
      variants={product.sourceProduct.variants}
      returnPath="/collection/products/source-product-1?platformProductId=platform-product-1"
    />);

    for (const name of ["categoryId", "shipFrom", "warehouse", "currency", "logisticsTemplate", "serviceTemplate", "unifiedInventory", "unifiedPrice", "dynamicFieldsJson"]) {
      expect(html).toContain(`name="${name}"`);
    }
    expect(html).toContain("售价与库存");
    expect(html).toMatch(/name="unifiedPrice"[^>]*value="19\.99"/);
    expect(html).toMatch(/type="number"[^>]*name="unifiedInventory"[^>]*value="120"/);
    expect(html).toContain("这一组售价和库存应用到每一行参与发布的规格");
    expect(html).toContain('name="skuSourceId" value="sku-white"');
    expect(html).not.toContain("统一售价与发布库存");
    expect(html).toContain("读取 SHEIN 类目字段");
    expect(html).not.toContain("参考店铺");
    expect(html).not.toContain("平台动态字段（JSON）");
    expect(html).toContain("保存发布草稿");
  });

  test("uses commercial console cards, status badges, toolbar actions, and clean row hierarchy", () => {
    const html = renderToStaticMarkup(<PlatformProductPool
      products={[{
        ...product,
        copyGeneration: { status: "pending_confirmation" },
        content: {
          ...product.content,
          title: { value: "Pearl Bow Necklace", source: "ai_suggestion" },
        },
      }]}
      stores={stores}
      selectedPlatform="shein-us-marketplace"
    />);
    expect(html).toContain('data-slot="card"');
    expect(html).toContain('data-slot="status-badge"');
    expect(html).toMatch(/<img[^>]*class="size-14 /);
    expect(html).toContain("批量发布");
    expect(html).toContain("批量删除");
    // 列表行只做清晰状态分流，不塞入长段 AI 说明与重生成大按钮。
    expect(html).not.toContain("重新生成标题和描述");
    expect(html).not.toContain("确认或自己改写后才能发布");
    expect(html).toContain("var(--shadow-card)");
    expect(html).toContain("bg-[var(--accent-brand)]");
    expect(html).not.toMatch(/#[0-9a-f]{6}/i);
  });

  test("displays publishing-draft fields without preselecting stores", () => {
    const html = renderToStaticMarkup(<PlatformProductPool products={[{
      ...product,
      createdAt: "2026-09-05T01:59:52.000Z",
      validationIssues: ["description:required", "skus:incomplete"],
      content: {
        ...product.content,
        categoryId: "women-shoes",
        defaults: { currency: "USD" },
        skus: [
          { sourceSkuId: "sku-white", enabled: true, price: { amount: "99", confirmed: true }, inventory: 0 },
          { sourceSkuId: "sku-gold", enabled: true, price: { amount: "109", confirmed: true }, inventory: 12 },
          { sourceSkuId: "sku-disabled", enabled: false, price: { amount: "999", confirmed: true }, inventory: 999 },
        ],
      },
    }]} stores={stores} selectedPlatform="shein-us-marketplace" initialFilter="all" />);
    for (const label of ["商品", "草稿状态", "平台类目", "售价 / 库存", "操作"]) {
      expect(html).toContain(`>${label}</th>`);
    }
    expect(html).not.toContain(">分组</th>");
    expect(html).not.toContain(">所属人员</th>");
    expect(html).not.toContain(">预发布店铺</th>");
    expect(html).not.toContain("备注");
    expect(html.match(/<th\s/g)).toHaveLength(6);
    expect(html.match(/<td\s/g)).toHaveLength(6);
    expect(html).toContain("待完善");
    expect(html).toContain(">描述</li>");
    expect(html).toContain(">售价/库存</li>");
    expect(html).toContain("USD 99.00–109.00");
    expect(html).toContain(">12 件</p>");
    expect(html).toContain("CNY 19.80");
    expect(html).toContain("09-05 09:59");
    expect(html).not.toContain("999");
    expect(html).not.toContain("2026-09-08");
    expect(html).toContain(">发布</button>");
  });

  test("selects target stores directly from the publishing draft", () => {
    const html = renderToStaticMarkup(<PlatformProductPublishDialog
      platformDraftId="platform-product-1"
      revisionId="revision-1"
      title="Pearl Bow Necklace"
      stores={stores}
      onClose={() => undefined}
    />);

    expect(html).toContain("选择发布店铺");
    expect(html).toContain('aria-label="全选可选店铺"');
    expect(html).toContain(">全选<");
    expect(html).toContain("SHEIN 美国店");
    expect(html).toContain('type="checkbox"');
    expect(html).toContain('value="store-1"');
    expect(html).toContain("确认创建发布任务");
    expect(html).not.toContain("检查并继续");
    expect(html).not.toContain("预检");
    expect(html).not.toContain("尚未生成店铺草稿");
    expect(html).not.toContain("预发布店铺");
  });

  test("points at the store page when the store is not connected yet", () => {
    const html = renderToStaticMarkup(<PlatformProductPublishDialog
      platformDraftId="platform-product-1"
      revisionId="revision-1"
      title="Pearl Bow Necklace"
      stores={[{ storeId: "store-1", name: "女鞋-002", platform: "shein-us-marketplace", connectionStatus: "needs_login" }]}
      onClose={() => undefined}
    />);

    expect(html).toContain("店铺未连接");
    expect(html).toContain('href="/stores"');
    expect(html).not.toContain("尚未生成店铺草稿");
  });

  test("checks store history before enabling connected publication targets", () => {
    const html = renderToStaticMarkup(<PlatformProductPublishDialog
      platformDraftId="platform-product-1"
      revisionId="revision-1"
      title="Pearl Bow Necklace"
      stores={[{ storeId: "store-1", name: "SHEIN 美国店", platform: "shein-us-marketplace", connectionStatus: "connected" }]}
      onClose={() => undefined}
    />);

    expect(html).toContain("正在查询…");
    expect(html).toMatch(/<input[^>]+disabled=""[^>]*>/);
    expect(html).not.toContain("尚未生成店铺草稿");
    expect(html).not.toContain("店铺未连接");
  });

  test("shows the claim-created inventory without inventing an unconfirmed selling price", () => {
    const html = renderToStaticMarkup(<PlatformProductPool
      products={[{ ...product, validationIssues: ["category:required", "skus:incomplete"] }]}
      stores={stores}
      selectedPlatform="shein-us-marketplace"
      initialFilter="all"
    />);
    expect(html).not.toContain("USD");
    expect(html).not.toContain("2026-09-08");
    expect(html).toContain("待完善");
    expect(html).toContain(">类目</li>");
    expect(html).toContain(">售价/库存</li>");
    expect(html).toContain("CNY 19.80");
    expect(html).toContain("待设置");
    expect(html).toContain(">150 件</p>");
    expect(html).not.toContain("选择店铺");
  });

  test("shows a confirmed unified price even before the store currency is configured", () => {
    const html = renderToStaticMarkup(<PlatformProductPool
      products={[{
        ...product,
        content: {
          ...product.content,
          defaults: { shipFrom: "", warehouse: "", currency: "", logisticsTemplate: "", serviceTemplate: "" },
          skus: [{ sourceSkuId: "sku-white", name: "White", enabled: true, inventory: 0, price: { amount: "99", confirmed: true } }],
        },
      }]}
      stores={stores}
      selectedPlatform="shein-us-marketplace"
    />);

    expect(html).toContain("99.00");
    expect(html).not.toContain("待设置");
    expect(html).toContain(">0 件</p>");
  });

  test("keeps the empty state clean and actionable without inventing rows", () => {
    const html = renderToStaticMarkup(<PlatformProductPool
      products={[]}
      stores={stores}
      selectedPlatform="shein-us-marketplace"
      claimableProducts={[{
        sourceProductId: "source-product-2",
        sourcePlatform: "1688",
        sourceProductCode: "1688-2",
        title: "金色耳环",
      }]}
    />);
    expect(html).not.toContain("bg-[var(--garden-plum)]");
    expect(html).toContain("还没有发布草稿");
    expect(html).toContain("领取采集商品（1）");
    expect(html).not.toContain("<table");
  });

  test("offers only unclaimed products as visible claim choices", () => {
    const html = renderToStaticMarkup(<PlatformProductClaimForm
      products={[{
        sourceProductId: "source-product-2",
        sourcePlatform: "1688",
        sourceProductCode: "1688-2",
        title: "金色耳环",
        imageResourceRef: "main/02.jpg",
      }]}
      selectedPlatform="shein-us-marketplace"
    />);

    expect(html).toContain("领取新商品");
    expect(html).toContain("金色耳环");
    expect(html).toContain('name="sourceProductId" value="source-product-2"');
    expect(html).toContain('已选择 <span class="font-semibold tabular-nums text-[var(--text-primary)]">0</span> 件');
    expect(html).toContain("确认领取");
  });

  test("renders header claim drawer trigger with unclaimed count and collapses uninitialized spec mapping", () => {
    const triggerHtml = renderToStaticMarkup(<PlatformProductClaimTrigger
      products={[
        { sourceProductId: "s-1", sourcePlatform: "1688", sourceProductCode: "c-1", title: "商品一" },
        { sourceProductId: "s-2", sourcePlatform: "1688", sourceProductCode: "c-2", title: "商品二" },
      ]}
      selectedPlatform="shein-us-marketplace"
    />);
    expect(triggerHtml).toContain("领取新商品");
    expect(triggerHtml).toContain(">2<");
    expect(triggerHtml).toContain('aria-haspopup="dialog"');

    const selectorHtml = renderToStaticMarkup(<PlatformProductSpecSelector
      platformProduct={product}
      variants={product.sourceProduct.variants}
      returnPath="/publishing/drafts/platform-product-1"
    />);
    expect(selectorHtml).toContain("平台规格映射（读取类目字段后可调整）");
    expect(selectorHtml).not.toContain("平台值 ID");
  });

  test("formats store publish quota labels for all states", () => {
    expect(formatStorePublishQuota(undefined, true)).toEqual({ text: "额度查询中…", tone: "muted" });
    expect(formatStorePublishQuota(undefined, false)).toBeNull();
    expect(formatStorePublishQuota({ storeId: "s1", status: "unsupported" }, false)).toBeNull();
    expect(formatStorePublishQuota({ storeId: "s1", status: "error", detail: "boom" }, false)).toEqual({
      text: "额度读取失败",
      tone: "muted",
    });
    expect(formatStorePublishQuota({
      storeId: "s1", status: "ok", isControlled: false, totalQuota: null, availableQuota: null, usedCount: null,
    }, false)).toEqual({ text: "可发布额度：不限", tone: "muted" });
    expect(formatStorePublishQuota({
      storeId: "s1", status: "ok", isControlled: true, totalQuota: 232, availableQuota: 221, usedCount: 11,
    }, false)).toEqual({ text: "可发布额度 221 / 232", tone: "normal" });
    expect(formatStorePublishQuota({
      storeId: "s1", status: "ok", isControlled: true, totalQuota: 232, availableQuota: 0, usedCount: 232,
    }, false)).toEqual({ text: "可发布额度 0 / 232", tone: "danger" });
    expect(formatStorePublishQuota({
      storeId: "s1", status: "ok", isControlled: true, totalQuota: 29, availableQuota: 1, usedCount: 28,
    }, false, 2)).toEqual({ text: "可发布额度 1 / 29", tone: "danger" });
    expect(formatStorePublishQuota({
      storeId: "s1", status: "ok", isControlled: true, totalQuota: 29, availableQuota: 1, usedCount: 28,
    }, false, 1)).toEqual({ text: "可发布额度 1 / 29", tone: "normal" });
  });

  test("counts enabled SKCs and flags stores whose remaining quota is lower than required SKCs", () => {
    expect(countDraftSkcs({
      variantAxes: [
        { axisCode: "color", sourceName: "颜色" },
        { axisCode: "size", sourceName: "尺码" },
      ],
      skus: [
        { enabled: true, selections: [{ axisCode: "color", valueId: "black" }, { axisCode: "size", valueId: "36" }] },
        { enabled: true, selections: [{ axisCode: "color", valueId: "black" }, { axisCode: "size", valueId: "37" }] },
        { enabled: true, selections: [{ axisCode: "color", valueId: "brown" }, { axisCode: "size", valueId: "36" }] },
        { enabled: false, selections: [{ axisCode: "color", valueId: "beige" }, { axisCode: "size", valueId: "36" }] },
      ],
    })).toBe(2);

    expect(isStoreQuotaInsufficient({
      storeId: "s1", status: "ok", isControlled: true, totalQuota: 29, availableQuota: 1, usedCount: 28,
    }, 2)).toBe(true);
    expect(isStoreQuotaInsufficient({
      storeId: "s1", status: "ok", isControlled: true, totalQuota: 29, availableQuota: 2, usedCount: 27,
    }, 2)).toBe(false);
    expect(isStoreQuotaInsufficient({
      storeId: "s1", status: "ok", isControlled: false, totalQuota: null, availableQuota: null, usedCount: null,
    }, 5)).toBe(false);
  });

  test("excludes already-published drafts from 待发布 and shows 已发布 tab and badge", () => {
    const html = renderToStaticMarkup(<PlatformProductPool
      products={[
        { ...product, platformProductId: "draft-ready", validationIssues: [] },
        { ...product, platformProductId: "draft-published", validationIssues: [], hasPublishedAttempts: true },
        { ...product, platformProductId: "draft-missing", validationIssues: ["title:required"] },
      ]}
      stores={stores}
      selectedPlatform="shein-us-marketplace"
    />);
    expect(html).toContain("全部草稿");
    expect(html).toContain(">3<");
    expect(html).toContain("待发布");
    expect(html).toContain("已发布");
    expect(html).toContain("仅看需人工处理");
    expect(html).toMatch(/已发布<\/span><span[^>]*>1</);
    expect(html).toMatch(/待发布<\/span><span[^>]*>1</);
    expect(html).toMatch(/仅看需人工处理<\/span><span[^>]*>1</);
  });
});
