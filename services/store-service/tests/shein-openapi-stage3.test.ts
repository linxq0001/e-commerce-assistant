import { randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sharp from "sharp";
import { prepareUploadImage } from "../src/shein-upload-image.js";
import { fileURLToPath } from "node:url";
import { describe, expect, test, vi } from "vitest";
import {
  buildSheinPublishPayload,
  collectPublicationMediaTasks,
  createSheinOpenApiClient,
  SHEIN_OPENAPI_PROD_AUTHORIZE_BASE_URL,
  SHEIN_OPENAPI_PROD_BASE_URL,
} from "../src/shein-openapi.js";

test("上传清单只保留有启用尺码的颜色，包括商品图、方图和色卡", () => {
  const colors = ["silver", "black", "gold"];
  const sku = (valueId: string, enabled: boolean) => ({ enabled, selections: [{ axisCode: "color", valueId }] });
  const content = {
    variantAxes: [{ axisCode: "color", values: colors.map((valueId) => ({ valueId })) }],
    skus: [sku("gold", true), sku("silver", false), sku("silver", true), sku("black", false)],
    media: colors.map((colorValueId) => ({ colorValueId, assetRef: colorValueId + ".jpg" })),
    generatedSkcMedia: {
      colors: colors.map((colorValueId) => ({
        colorValueId,
        square: { assetRef: colorValueId + "-square.jpg" },
        swatch: { assetRef: colorValueId + "-swatch.jpg" },
      })),
    },
  };
  expect(collectPublicationMediaTasks(content).map((task) => task.assetRef)).toEqual([
    "silver.jpg", "silver-square.jpg", "silver-swatch.jpg",
    "gold.jpg", "gold-square.jpg", "gold-swatch.jpg",
  ]);
  expect(collectPublicationMediaTasks({ ...content, skus: colors.map((id) => sku(id, false)) })).toEqual([]);
});

function okJson(body: unknown) {
  return { ok: true, status: 200, text: async () => JSON.stringify(body) };
}

function makeTestClient(fetchMock: typeof fetch) {
  return createSheinOpenApiClient({
    env: "prod",
    baseUrl: SHEIN_OPENAPI_PROD_BASE_URL,
    authorizeBaseUrl: SHEIN_OPENAPI_PROD_AUTHORIZE_BASE_URL,
    appId: "test-app",
    appSecret: "test-val",
    fetchImpl: fetchMock,
    now: () => 1_734_000_000_000,
    randomKey: () => "12345",
  });
}

const testCreds = { openKeyId: "test-open-id", secretKey: "test-store-val" };
const sampleLocalFile = fileURLToPath(import.meta.url);

describe("SHEIN OpenAPI Stage 3", () => {
  test("发布缺少 SPU 时仅记录追踪号和响应结构", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const client = makeTestClient(vi.fn().mockResolvedValue(okJson({
        code: "0", traceId: "trace-123", msg: "private-message",
        info: { data: { spu_name: "private-spu" }, secretKey: "private-secret" },
      })));
      await expect(client.publishOrEdit(testCreds, { title: "private-title" })).rejects.toThrow("missing spu_name");
      expect(warn).toHaveBeenCalledWith("SHEIN publishOrEdit missing SPU", {
        traceId: "trace-123", code: "0", infoType: "object", fields: ["data"], dataType: "object",
      });
      expect(JSON.stringify(warn.mock.calls)).not.toMatch(/private-|test-open-id|test-store-val|secretKey/);
    } finally {
      warn.mockRestore();
    }
  });

  test("发布缺少 SPU 时区分业务拒绝(shein_openapi_rejected)与结构异常(shein_openapi_invalid_response)", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const rejectedClient = makeTestClient(vi.fn().mockResolvedValue(okJson({
        code: "0",
        traceId: "trace-sku-dup",
        msg: "OK",
        info: {
          pre_valid_result: [
            {
              form_name: "供应信息",
              messages: ["卖家SKU重复。卖家sku: SKU-1与SKC: sx1重复"],
            },
          ],
        },
      })));
      await expect(rejectedClient.publishOrEdit(testCreds, { title: "test" })).rejects.toMatchObject({
        code: "shein_openapi_rejected",
        status: 409,
        message: "SHEIN publishOrEdit response is missing spu_name. (供应信息: 卖家SKU重复。卖家sku: SKU-1与SKC: sx1重复)",
      });

      const invalidClient = makeTestClient(vi.fn().mockResolvedValue(okJson({
        code: "0",
        traceId: "trace-unknown-shape",
        msg: "OK",
        info: { unexpected: "value" },
      })));
      await expect(invalidClient.publishOrEdit(testCreds, { title: "test" })).rejects.toMatchObject({
        code: "shein_openapi_invalid_response",
        status: 409,
      });
    } finally {
      warn.mockRestore();
    }
  });

  test("发布缺少 SPU 且包含 errorList 时将平台明细透传到错误消息中", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const client = makeTestClient(vi.fn().mockResolvedValue(okJson({
        code: "0", traceId: "trace-err-1", msg: "OK",
        info: { errorList: [{ errorMsg: "供应商款号重复" }] },
      })));
      await expect(client.publishOrEdit(testCreds, { title: "test" }))
        .rejects.toThrow("SHEIN publishOrEdit response is missing spu_name. (供应商款号重复)");
    } finally {
      warn.mockRestore();
    }
  });

  test("发布缺少 SPU 且包含 pre_valid_result 与 msg 时同样透传校验明细", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const client = makeTestClient(vi.fn().mockResolvedValue(okJson({
        code: "0", traceId: "trace-err-2", msg: "OK",
        info: {
          pre_valid_result: [{ failed_reason: "类目必填属性缺失" }],
          msg: "商品校验不通过",
        },
      })));
      await expect(client.publishOrEdit(testCreds, { title: "test" }))
        .rejects.toThrow("SHEIN publishOrEdit response is missing spu_name. (类目必填属性缺失; 商品校验不通过)");
    } finally {
      warn.mockRestore();
    }
  });

  test("发布缺少 SPU 且 info 为空时透传顶层 msg，结构未知时透传脱敏响应摘要", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const topMsgClient = makeTestClient(vi.fn().mockResolvedValue(okJson({
        code: "0", traceId: "trace-err-3", msg: "商品图片不符合规范",
        info: null,
      })));
      await expect(topMsgClient.publishOrEdit(testCreds, { title: "test" }))
        .rejects.toThrow("SHEIN publishOrEdit response is missing spu_name. (商品图片不符合规范)");

      const unknownShapeClient = makeTestClient(vi.fn().mockResolvedValue(okJson({
        code: "0", traceId: "trace-err-4", msg: "OK",
        info: { extraNotice: "尺码表异常", secretKey: "should-not-leak" },
      })));
      const caught = await unknownShapeClient.publishOrEdit(testCreds, { title: "test" })
        .catch((error: unknown) => (error instanceof Error ? error.message : String(error)));
      expect(caught).toContain("traceId=trace-err-4");
      expect(caught).toContain("尺码表异常");
      expect(caught).not.toContain("secretKey");
      expect(caught).not.toContain("should-not-leak");
    } finally {
      warn.mockRestore();
    }
  });

  test("发布返回 pre_valid_result.messages 时透传模块名与具体校验消息", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const client = makeTestClient(vi.fn().mockResolvedValue(okJson({
        code: "0", traceId: "trace-pre-valid", msg: "OK",
        info: {
          success: false,
          spu_name: null,
          skc_list: null,
          version: null,
          pre_valid_result: [
            {
              module: "category_attribute",
              form: "product_attribute",
              form_name: "商品属性",
              messages: ["属性「鞋面材质」为必填项"],
              other_language_message_map: null,
              skc_error_message_map: null,
            },
          ],
          field_valid_result: null,
        },
      })));
      await expect(client.publishOrEdit(testCreds, { title: "test" }))
        .rejects.toThrow("SHEIN publishOrEdit response is missing spu_name. (商品属性: 属性「鞋面材质」为必填项)");
    } finally {
      warn.mockRestore();
    }
  });

  test("小方图等比放大至 900×900 无白边，小矩形图先等比放大长边再补白，拒绝错误色块尺寸和损坏文件", async () => {
    const squareSource = await sharp({ create: { width: 310, height: 310, channels: 3, background: "red" } }).jpeg().toBuffer();
    const squareImage = await prepareUploadImage(squareSource, 1);
    expect(await sharp(squareImage.data).metadata()).toMatchObject({ width: 900, height: 900, format: "png" });
    const corner = await sharp(squareImage.data).extract({ left: 0, top: 0, width: 1, height: 1 }).raw().toBuffer();
    expect(corner[0]).toBeGreaterThan(200);
    expect(corner[1]).toBeLessThan(50);

    const rectSource = await sharp({ create: { width: 600, height: 800, channels: 3, background: "red" } }).jpeg().toBuffer();
    const rectImage = await prepareUploadImage(rectSource, 2);
    expect(await sharp(rectImage.data).metadata()).toMatchObject({ width: 900, height: 900, format: "png" });
    const topCenter = await sharp(rectImage.data).extract({ left: 450, top: 0, width: 1, height: 1 }).raw().toBuffer();
    const leftCenter = await sharp(rectImage.data).extract({ left: 0, top: 450, width: 1, height: 1 }).raw().toBuffer();
    expect(topCenter[1]).toBeLessThan(50);
    expect([...leftCenter].slice(0, 3)).toEqual([255, 255, 255]);

    await expect(prepareUploadImage(squareSource, 6)).rejects.toThrow(/80×80/);
    await expect(prepareUploadImage(Buffer.from("bad"), 2)).rejects.toThrow(/无法读取/);
  });

  test("无损 PNG 超过 3 MB 时自动降级为高质量 JPEG", async () => {
    const source = await sharp(randomBytes(1600 * 1200 * 3), { raw: { width: 1600, height: 1200, channels: 3 } })
      .jpeg({ quality: 90 })
      .toBuffer();
    const image = await prepareUploadImage(source, 2);
    expect(image.extension).toBe("jpg");
    expect(image.data.length).toBeLessThanOrEqual(3 * 1024 * 1024);
    expect(await sharp(image.data).metadata()).toMatchObject({ width: 1600, height: 1600, format: "jpeg" });
  });

  test("网络异常只重试三次，保留最后失败的图号", async () => {
    vi.useFakeTimers();
    try {
      const fetchMock = vi.fn(async () => { throw new Error("offline"); });
      const result = makeTestClient(fetchMock).runPublicationStep(testCreds, {
        attemptId: "test", platformStoreId: "shop", storeId: "s", categoryId: "1", productCode: "sku",
        submissionMode: "manual", step: "media_upload", revisionId: "r", mediaReceipts: {},
        content: { media: [{ colorValueId: "black", sourceResourceId: "pic", assetRef: "https://example.test/a" }] },
      });
      await vi.runAllTimersAsync();
      expect(await result).toMatchObject({ state: "mismatch", mediaUpload: { resourceId: "pic", completed: 0 } });
      expect(fetchMock).toHaveBeenCalledTimes(4);
    } finally { vi.useRealTimers(); }
  });

  test("跨客户端续传时只处理剩余图片，业务拒绝不重试，替换后继续", async () => {
    const urls: string[] = [];
    const fetchMock = vi.fn(async (_url, init) => {
      const url = JSON.parse(String(init?.body)).original_url;
      urls.push(url);
      return okJson(url.endsWith("bad") ? { code: "99", msg: "图片尺寸错误" } : { code: "0", info: { image_url: url } });
    }) as unknown as typeof fetch;
    const run = (name: string, mediaReceipts: Record<string, string>) => makeTestClient(fetchMock).runPublicationStep(testCreds, {
      attemptId: "test", platformStoreId: "shop", storeId: "s", categoryId: "1", productCode: "sku",
      submissionMode: "manual", step: "media_upload", revisionId: "r", mediaReceipts,
      content: { media: ["a", name].map((id) => ({ colorValueId: "black", sourceResourceId: id, assetRef: "https://example.test/" + id })) },
    });
    const first = await run("bad", {});
    expect(first).toMatchObject({ state: "progressed", mediaUpload: { total: 2, completed: 1 } });
    const failed = await run("bad", first.mediaUpload!.receipts);
    expect(failed).toMatchObject({ state: "mismatch", mediaUpload: { resourceId: "bad", completed: 1 } });
    const last = await run("fixed", failed.mediaUpload!.receipts);
    expect(last).toMatchObject({ state: "verified", mediaUpload: { completed: 2 } });
    expect(urls).toEqual(["https://example.test/a", "https://example.test/bad", "https://example.test/fixed"]);
  });

  test("uploadPic sends multipart FormData with signed headers and no manual Content-Type", async () => {
    let capturedUrl = "";
    let capturedHeaders: Record<string, string> = {};
    let capturedForm: FormData | null = null;

    const fetchMock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      capturedUrl = String(input);
      capturedHeaders = (init?.headers ?? {}) as Record<string, string>;
      capturedForm = init?.body instanceof FormData ? init.body : null;
      return okJson({
        code: "0",
        msg: "OK",
        info: {
          image_url: "https://img.example.test/images3_spmp/2026/12/13/main-boot.png",
          width: 1200,
          height: 1600,
          size: 40960,
          image_hex_type: "PNG",
        },
      });
    }) as unknown as typeof fetch;

    const client = makeTestClient(fetchMock);
    const uploaded = await client.uploadPic(testCreds, {
      filePath: sampleLocalFile,
      imageType: 1,
      fileName: "main-boot.png",
    });

    expect(capturedUrl).toBe(`${SHEIN_OPENAPI_PROD_BASE_URL}/open-api/goods/upload-pic`);
    expect(capturedHeaders["x-lt-openKeyId"]).toBe("test-open-id");
    expect(capturedHeaders["x-lt-timestamp"]).toBe("1734000000000");
    expect(capturedHeaders["x-lt-signature"]).toMatch(/^12345/);
    expect(capturedHeaders["Content-Type"]).toBeUndefined();
    expect(capturedHeaders["content-type"]).toBeUndefined();
    expect(capturedForm).not.toBeNull();
    expect(capturedForm!.get("image_type")).toBe("1");
    const filePart = capturedForm!.get("file");
    expect(filePart).toBeInstanceOf(Blob);
    expect((filePart as File).name).toBe("main-boot.png");

    expect(uploaded).toEqual({
      imageUrl: "https://img.example.test/images3_spmp/2026/12/13/main-boot.png",
      width: 1200,
      height: 1600,
      size: 40960,
      imageHexType: "PNG",
    });
  });

  test("transformPic and queryPublishFillInStandard parse SHEIN OpenAPI responses", async () => {
    const calls: Array<{ path: string; body: Record<string, unknown> }> = [];
    const fetchMock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(String(input));
      const body = init?.body ? JSON.parse(String(init.body)) as Record<string, unknown> : {};
      calls.push({ path: url.pathname, body });

      if (url.pathname === "/open-api/goods/transform-pic") {
        return okJson({
          code: "0",
          msg: "OK",
          info: { transformed: "https://img.example.test/transformed/pic1.jpg" },
        });
      }
      if (url.pathname === "/open-api/goods/query-publish-fill-in-standard") {
        return okJson({
          code: "0",
          msg: "OK",
          info: {
            default_language: "en",
            currency: "USD",
            supplier_code_in_spu_dimension: true,
            fill_in_standard_list: [
              { field_key: "brand_code", show: true, required: false },
              { field_key: "supplier_code", show: true, required: true },
            ],
            picture_config_list: [{ image_type: 1, min_count: 1 }],
          },
        });
      }
      throw new Error(`Unexpected URL: ${url.pathname}`);
    }) as unknown as typeof fetch;

    const client = makeTestClient(fetchMock);
    const transformed = await client.transformPic(testCreds, {
      originalUrl: "https://cdn.example.test/raw-pic.jpg",
      imageType: 2,
    });
    expect(transformed).toEqual({ imageUrl: "https://img.example.test/transformed/pic1.jpg" });
    expect(calls[0]).toEqual({
      path: "/open-api/goods/transform-pic",
      body: { image_type: 2, original_url: "https://cdn.example.test/raw-pic.jpg" },
    });

    const standard = await client.queryPublishFillInStandard(testCreds, { categoryId: "8735" });
    expect(calls[1]).toEqual({
      path: "/open-api/goods/query-publish-fill-in-standard",
      body: { category_id: 8735 },
    });
    expect(standard.defaultLanguage).toBe("en");
    expect(standard.currency).toBe("USD");
    expect(standard.supplierCodeInSpuDimension).toBe(true);
    expect(standard.fillInStandardList).toEqual([
      { fieldKey: "brand_code", show: true, required: false },
      { fieldKey: "supplier_code", show: true, required: true },
    ]);
    expect(standard.pictureConfigList).toHaveLength(1);
  });

  test("buildSheinPublishPayload maps multi-select attrs, no-brand, custom color, defaults, media types, and warehouse", () => {
    const content = {
      title: { value: "Women Chunky Ankle Boots" },
      description: { value: "Comfortable chunky heel ankle boots." },
      productCode: { value: "BOOT-2026-01" },
      dynamicFields: {
        brand: { value: "no-brand" },
        "101": { value: ["1001", "1002"] },
        "102": { value: "PU Leather" },
      },
      variantAxes: [
        {
          axisCode: "color",
          platformAttributeId: "27",
          platformAttributeLabel: "颜色",
          values: [
            {
              valueId: "c-blk",
              sourceLabel: "黑色",
              platformValueId: "",
              platformValueLabel: "Matte Black",
              platformValueSource: "custom",
            },
          ],
        },
        {
          axisCode: "size",
          platformAttributeId: "87",
          platformAttributeLabel: "尺码",
          values: [
            {
              valueId: "s-38",
              sourceLabel: "CN38",
              platformValueId: "3800",
              platformValueLabel: "CN38",
              platformValueSource: "platform",
            },
          ],
        },
      ],
      skus: [
        {
          enabled: true,
          storeSku: "BOOT-2026-01-BLK-38",
          price: { amount: 28.5, currency: "USD" },
          inventory: 45,
          selections: [
            { axisCode: "color", valueId: "c-blk" },
            { axisCode: "size", valueId: "s-38" },
          ],
        },
        {
          enabled: false,
          storeSku: "BOOT-2026-01-BLK-39",
          price: { amount: 28.5, currency: "USD" },
          inventory: 0,
          selections: [
            { axisCode: "color", valueId: "c-blk" },
            { axisCode: "size", valueId: "s-39" },
          ],
        },
      ],
      media: [
        { colorValueId: "c-blk", assetRef: "mock-assets/m1.jpg", sourceRole: "gallery", sourceResourceId: "r-1" },
        { colorValueId: "c-blk", assetRef: "mock-assets/m2.jpg", sourceRole: "gallery", sourceResourceId: "r-2" },
      ],
      generatedSkcMedia: {
        colors: [{
          colorValueId: "c-blk",
          square: { assetRef: "mock-assets/sq.jpg" },
          swatch: { assetRef: "mock-assets/sw.jpg" },
        }],
      },
    };

    const uploadedUrls = new Map<string, string>([
      ["1:mock-assets/m1.jpg", "https://img.example.test/m1.jpg"],
      ["2:mock-assets/m2.jpg", "https://img.example.test/m2.jpg"],
      ["5:mock-assets/sq.jpg", "https://img.example.test/sq.jpg"],
      ["6:mock-assets/sw.jpg", "https://img.example.test/sw.jpg"],
    ]);

    const result = buildSheinPublishPayload({
      categoryId: "8735",
      productTypeId: 4001,
      content,
      uploadedUrls,
      warehouseCode: "WH-JFK-01",
    });

    expect(result.mismatches).toEqual([]);
    expect(result.payload).toEqual({
      category_id: 8735,
      product_type_id: 4001,
      brand_code: "",
      supplier_code: "BOOT-2026-01",
      multi_language_name_list: [{ language: "en", name: "Women Chunky Ankle Boots" }],
      multi_language_desc_list: [{ language: "en", name: "Comfortable chunky heel ankle boots." }],
      site_list: [{ main_site: "shein", sub_site_list: ["shein-us"] }],
      product_attribute_list: [
        { attribute_id: 101, attribute_value_id: 1001 },
        { attribute_id: 101, attribute_value_id: 1002 },
        { attribute_id: 102, attribute_value_id: 0, attribute_extra_value: "PU Leather" },
      ],
      skc_list: [{
        skc_name: "",
        supplier_code: "BOOT-2026-01",
        shelf_way: "1",
        sale_attribute: { attribute_id: 27, custom_attribute_value: "Matte Black" },
        image_info: {
          image_info_list: [
            { image_sort: 1, image_type: 1, image_url: "https://img.example.test/m1.jpg" },
            { image_sort: 2, image_type: 2, image_url: "https://img.example.test/m2.jpg" },
            { image_sort: 3, image_type: 5, image_url: "https://img.example.test/sq.jpg" },
            { image_sort: 4, image_type: 6, image_url: "https://img.example.test/sw.jpg" },
          ],
        },
        sku_list: [{
          sku_code: "",
          supplier_sku: "BOOT-2026-01-BLK-38",
          mall_state: 1,
          stop_purchase: 1,
          sale_attribute_list: [{ attribute_id: 87, attribute_value_id: 3800 }],
          cost_info: { cost_price: "28.50", currency: "USD" },
          weight: 500,
          length: "25",
          width: "15",
          height: "10",
          stock_info_list: [{ inventory_num: 45, supplier_warehouse_id: "WH-JFK-01" }],
        }],
      }],
    });
  });

  test("buildSheinPublishPayload serializes numeric free-text attributes (like Product Model) via attribute_extra_value", () => {
    const baseContent = {
      title: { value: "Women Glitter Sneakers" },
      description: { value: "Sparkly slip-on trainers." },
      productCode: { value: "1029825365348" },
      dynamicFields: {
        101: { value: "1001" },
        1000546: { value: "8801" },
      },
      variantAxes: [
        {
          axisCode: "color",
          platformAttributeId: "27",
          values: [{ valueId: "c1", platformValueLabel: "Silver", sourceLabel: "Silver" }],
        },
        {
          axisCode: "size",
          platformAttributeId: "87",
          values: [{ valueId: "s1", platformValueId: "3800", platformValueLabel: "CN38" }],
        },
      ],
      skus: [{
        enabled: true,
        storeSku: "SKU-1",
        inventory: 0,
        price: { amount: "29.00", currency: "USD" },
        selections: [
          { axisCode: "color", valueId: "c1" },
          { axisCode: "size", valueId: "s1" },
        ],
      }],
      media: [{ colorValueId: "c1", sourceRole: "main", assetRef: "mock-assets/m1.jpg" }],
    };
    const uploadedUrls = new Map<string, string>([
      ["1:mock-assets/m1.jpg", "https://img.example.test/m1.jpg"],
    ]);

    const withTemplate = buildSheinPublishPayload({
      categoryId: "1913",
      productTypeId: 4001,
      content: baseContent,
      uploadedUrls,
      warehouseCode: "WH-JFK-01",
      attributeOptionsById: new Map<number, ReadonlySet<string>>([
        [101, new Set(["1001"])],
        [1000546, new Set()],
      ]),
    });
    expect(withTemplate.mismatches).toEqual([]);
    expect(withTemplate.payload?.product_attribute_list).toEqual([
      { attribute_id: 101, attribute_value_id: 1001 },
      { attribute_id: 1000546, attribute_value_id: 0, attribute_extra_value: "8801" },
    ]);

    const largeModelContent = {
      ...baseContent,
      dynamicFields: {
        101: { value: "1001" },
        1000546: { value: "1029825365348" },
      },
    };
    const withoutTemplate = buildSheinPublishPayload({
      categoryId: "1913",
      productTypeId: 4001,
      content: largeModelContent,
      uploadedUrls,
      warehouseCode: "WH-JFK-01",
    });
    expect(withoutTemplate.mismatches).toEqual([]);
    expect(withoutTemplate.payload?.product_attribute_list).toEqual([
      { attribute_id: 101, attribute_value_id: 1001 },
      { attribute_id: 1000546, attribute_value_id: 0, attribute_extra_value: "1029825365348" },
    ]);
  });

  test("runPublicationStep executes full automatic lifecycle and stagePublicationForm + submitStagedPublication works", async () => {
    let warehouseName = "其他仓库";
    let uploadCounter = 0;
    let transformCounter = 0;
    let publishCallCount = 0;
    let lastPublishPayload: Record<string, unknown> | null = null;

    const fetchMock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(String(input));
      if (url.pathname === "/open-api/goods/query-category-tree") {
        return okJson({
          code: "0",
          msg: "OK",
          info: {
            data: [{
              category_id: "8735",
              category_name: "女靴",
              last_category: true,
              product_type_id: 4001,
              children: [],
            }],
          },
        });
      }
      if (url.pathname === "/open-api/msc/warehouse/list") {
        return okJson({
          code: "0",
          msg: "OK",
          info: {
            list: [{ warehouseCode: "WH-JFK-1", warehouseName, saleCountryList: ["US"] }],
          },
        });
      }
      if (url.pathname === "/open-api/goods/upload-pic") {
        uploadCounter += 1;
        return okJson({
          code: "0",
          msg: "OK",
          info: { image_url: `https://img.example.test/uploaded/local-${uploadCounter}.jpg` },
        });
      }
      if (url.pathname === "/open-api/goods/transform-pic") {
        transformCounter += 1;
        const body = JSON.parse(String(init?.body ?? "{}")) as { original_url?: string };
        const name = String(body.original_url ?? "").split("/").pop() ?? `t-${transformCounter}.jpg`;
        return okJson({
          code: "0",
          msg: "OK",
          info: { transformed: `https://img.example.test/uploaded/${name}` },
        });
      }
      if (url.pathname === "/open-api/goods/product/publishOrEdit") {
        publishCallCount += 1;
        lastPublishPayload = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
        return okJson({
          code: "0",
          msg: "OK",
          info: {
            spu_name: `SPU-NEW-${publishCallCount}`,
            version: "1",
            skc_list: [{
              skc_name: "SKC-NEW-1",
              sku_list: [{ sku_code: "SKU-NEW-1", supplier_sku: "ITEM-S3-BLK-38" }],
            }],
          },
        });
      }
      if (url.pathname === "/open-api/goods/query-document-state") {
        return okJson({
          code: "0",
          msg: "OK",
          info: {
            data: [{
              spuName: "SPU-NEW-1",
              skcList: [{ skcName: "SKC-NEW-1", documentState: 2, failedReason: [] }],
            }],
          },
        });
      }
      throw new Error(`Unexpected URL: ${url.pathname}`);
    }) as unknown as typeof fetch;

    const content = {
      title: { value: "Women Lace-Up Boots" },
      description: { value: "Durable rubber sole." },
      productCode: { value: "ITEM-S3" },
      defaults: { currency: "USD", warehouse: "零界限-美东JFK" },
      dynamicFields: { brand: { value: "no-brand" } },
      variantAxes: [
        {
          axisCode: "color",
          platformAttributeId: "27",
          platformAttributeLabel: "颜色",
          values: [{ valueId: "c1", sourceLabel: "黑色", platformValueId: "81", platformValueLabel: "黑色" }],
        },
        {
          axisCode: "size",
          platformAttributeId: "87",
          platformAttributeLabel: "尺码",
          values: [{ valueId: "s1", sourceLabel: "CN38", platformValueId: "3800", platformValueLabel: "CN38" }],
        },
      ],
      skus: [{
        enabled: true,
        storeSku: "ITEM-S3-BLK-38",
        price: { amount: 31.99, currency: "USD" },
        inventory: 20,
        selections: [
          { axisCode: "color", valueId: "c1" },
          { axisCode: "size", valueId: "s1" },
        ],
      }],
      media: [
        { colorValueId: "c1", assetRef: sampleLocalFile, sourceRole: "gallery", sourceResourceId: "res-real-1" },
        { colorValueId: "c1", assetRef: "https://cdn.example.test/pad-1.jpg", sourceRole: "gallery", sourceResourceId: "res-pad-1" },
      ],
      generatedSkcMedia: {
        colors: [{ colorValueId: "c1", square: { assetRef: "https://cdn.example.test/square.jpg" } }],
      },
      firstListingPadResourceIds: ["res-pad-1"],
    };

    const client = makeTestClient(fetchMock);
    const baseStep = {
      storeId: "store-1",
      platformStoreId: "GS0000001",
      attemptId: "att-step-1",
      categoryId: "8735",
      content,
      submissionMode: "automatic" as const,
      revisionId: "rev-1",
      productCode: "ITEM-S3",
    };

    for (const step of ["editor_binding", "basic_information", "attributes", "variants", "sales_package_data"] as const) {
      const res = await client.runPublicationStep(testCreds, { ...baseStep, step });
      expect(res.state).toBe("verified");
      expect(res.verified).toBe(true);
    }

    const mediaRes = await client.runPublicationStep(testCreds, { ...baseStep, step: "media_upload" });
    expect(mediaRes.state).toBe("verified");
    expect(mediaRes.firstListingPads).toEqual([{
      color: "黑色",
      resourceId: "res-pad-1",
      platformImageId: "/uploaded/pad-1.jpg",
    }]);
    expect(mediaRes.firstListingGalleries).toEqual([{
      color: "黑色",
      platformImageIds: ["/uploaded/pad-1.jpg", "/uploaded/local-1.jpg"],
    }]);
    expect(uploadCounter).toBe(1);
    expect(transformCounter).toBe(2);

    const skuVerify = await client.runPublicationStep(testCreds, { ...baseStep, step: "sku_verification" });
    expect(skuVerify.state).toBe("verified");

    const review = await client.runPublicationStep(testCreds, {
      ...baseStep, submissionMode: "manual", step: "manual_review",
    });
    expect(review.state).toBe("verified");
    expect(Boolean(lastPublishPayload)).toBe(false);

    await client.runPublicationStep(testCreds, { ...baseStep, step: "automatic_submission" });
    expect(Boolean(lastPublishPayload)).toBe(false);
    expect(client.hasStagedPublication("att-step-1")).toBe(true);
    warehouseName = "零界限-美东JFK";
    const submitRes = await client.runPublicationStep(testCreds, { ...baseStep, step: "automatic_submission" });
    expect(submitRes).toEqual(expect.objectContaining({
      state: "platform_processing",
      platformProductId: "SPU-NEW-1",
    }));
    expect(client.hasStagedPublication("att-step-1")).toBe(false);
    expect((lastPublishPayload as Record<string, unknown> | null)?.supplier_code).toBe("ITEM-S3");

    expect(lastPublishPayload).toMatchObject({
      skc_list: [{ image_info: { image_info_list: [
        { image_type: 1, image_sort: 1, image_url: "https://img.example.test/uploaded/pad-1.jpg" },
        { image_type: 2, image_sort: 2, image_url: "https://img.example.test/uploaded/local-1.jpg" },
        { image_type: 5, image_sort: 3 },
      ] } }],
    });
    const syncRes = await client.runPublicationStep(testCreds, {
      ...baseStep,
      step: "status_sync",
      platformProductId: "SPU-NEW-1",
    });
    expect(syncRes).toEqual(expect.objectContaining({
      state: "published",
      platformProductId: "SPU-NEW-1",
    }));

    const stagedRes = await client.stagePublicationForm(testCreds, {
      storeId: "store-1",
      platformStoreId: "GS0000001",
      attemptId: "att-legacy-2",
      categoryId: "8735",
      content,
      revisionId: "rev-2",
      productCode: "ITEM-S3",
    });
    expect(stagedRes.state).toBe("verified");
    expect(client.hasStagedPublication("att-legacy-2")).toBe(true);

    expect(await client.submitStagedPublication({ ...testCreds, openKeyId: "other" }, { attemptId: "att-legacy-2" }))
      .toMatchObject({ state: "result_unknown" });
    const legacySubmit = await client.submitStagedPublication(testCreds, { attemptId: "att-legacy-2" });
    expect(legacySubmit).toEqual({
      state: "platform_processing",
      platformProductId: "SPU-NEW-2",
    });
    expect(client.hasStagedPublication("att-legacy-2")).toBe(false);
  });
});

test("两色同一文件分别上传三次，跨客户端续传保留相同平台地址的六个凭证", async ({ onTestFinished }) => {
  const dir = await mkdtemp(join(tmpdir(), "shein-pads-"));
  onTestFinished(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, "pad.png");
  await sharp({ create: { width: 1200, height: 1200, channels: 3, background: "red" } }).png().toFile(file);
  const ids = ["red", "blue"].flatMap((_, i) => [0, 1, 2].map(j => `library:${i}:${j}`));
  const media = ids.map((sourceResourceId, i) => ({
    sourceResourceId, colorValueId: i < 3 ? "red" : "blue", assetRef: file, sourceRole: "detail",
  }));
  const fetchMock = vi.fn(async () => okJson({ code: "0", info: { image_url: "https://img.example.test/same.png" } }));
  let receipts: Record<string, string> = {};
  for (let i = 1; i <= 6; i++) {
    const result = await makeTestClient(fetchMock as unknown as typeof fetch).runPublicationStep(testCreds, {
      attemptId: "test", platformStoreId: "shop", storeId: "s", categoryId: "1", productCode: "sku",
      submissionMode: "manual", step: "media_upload", revisionId: "r", mediaReceipts: receipts,
      content: { media, firstListingPadResourceIds: ids },
    });
    expect(result.mediaUpload?.completed).toBe(i);
    receipts = result.mediaUpload!.receipts;
    if (i === 6) expect(result.firstListingPads?.map(p => p.resourceId)).toEqual(ids);
  }
  expect(fetchMock).toHaveBeenCalledTimes(6);
  expect(Object.keys(receipts)).toHaveLength(6);
});

test("status_sync 缺失 SPU 时遇到搜索超时或耗尽预算直接收敛为 not_found 而不抛中止错误", async () => {
  const abortMock = vi.fn(async () => {
    throw new DOMException("This operation was aborted", "AbortError");
  });
  const abortClient = makeTestClient(abortMock as unknown as typeof fetch);
  await expect(abortClient.runPublicationStep(testCreds, {
    attemptId: "att-sync-abort",
    platformStoreId: "GS0000001",
    storeId: "store-1",
    categoryId: "8735",
    productCode: "ITEM-ABORT",
    submissionMode: "automatic",
    step: "status_sync",
    revisionId: "rev-1",
    content: { title: { value: "Unmatched Shoe" }, skus: [{ enabled: true, storeSku: "SKU-MISS" }] },
  })).resolves.toMatchObject({ state: "not_found", verified: true });
  expect(abortMock).toHaveBeenCalledTimes(1);

  let fakeNow = 1_734_000_000_000;
  let pagesFetched = 0;
  const budgetClient = createSheinOpenApiClient({
    env: "prod",
    baseUrl: SHEIN_OPENAPI_PROD_BASE_URL,
    authorizeBaseUrl: SHEIN_OPENAPI_PROD_AUTHORIZE_BASE_URL,
    appId: "test-app",
    appSecret: "test-val",
    timeoutMs: 15_000,
    now: () => fakeNow,
    randomKey: () => "12345",
    fetchImpl: (async () => {
      pagesFetched += 1;
      fakeNow += 35_000;
      return okJson({
        code: "0",
        info: {
          data: Array.from({ length: 10 }, (_, index) => ({
            spuName: `SPU-OTHER-${pagesFetched}-${index}`,
            supplierCode: "OTHER",
            skcList: [],
          })),
        },
      });
    }) as unknown as typeof fetch,
  });
  await expect(budgetClient.runPublicationStep(testCreds, {
    attemptId: "att-sync-budget",
    platformStoreId: "GS0000001",
    storeId: "store-1",
    categoryId: "8735",
    productCode: "ITEM-BUDGET",
    submissionMode: "automatic",
    step: "status_sync",
    revisionId: "rev-1",
    content: { title: { value: "Unmatched Shoe" }, skus: [{ enabled: true, storeSku: "SKU-MISS" }] },
  })).resolves.toMatchObject({ state: "not_found", verified: true });
  expect(pagesFetched).toBe(1);
});

test("配置 SHEIN_OPENAPI_MEDIA_BATCH_SIZE 时按批量并发上传图片并保留断点续传", async () => {
  const previous = process.env.SHEIN_OPENAPI_MEDIA_BATCH_SIZE;
  process.env.SHEIN_OPENAPI_MEDIA_BATCH_SIZE = "3";
  try {
    const fetchMock = vi.fn(async (_url, init) => {
      const url = JSON.parse(String(init?.body)).original_url;
      return okJson({ code: "0", info: { image_url: url } });
    }) as unknown as typeof fetch;
    const client = makeTestClient(fetchMock);
    const stepBase = {
      attemptId: "att-batch-media",
      platformStoreId: "GS0000001",
      storeId: "store-1",
      categoryId: "8735",
      productCode: "SKU-BATCH",
      submissionMode: "automatic" as const,
      step: "media_upload" as const,
      revisionId: "rev-1",
      content: {
        media: ["m1", "m2", "m3", "m4"].map((id) => ({
          colorValueId: "black",
          sourceResourceId: id,
          assetRef: `https://example.test/${id}.jpg`,
        })),
      },
    };

    const first = await client.runPublicationStep(testCreds, { ...stepBase, mediaReceipts: {} });
    expect(first).toMatchObject({ state: "progressed", mediaUpload: { total: 4, completed: 3 } });
    const second = await client.runPublicationStep(testCreds, { ...stepBase, mediaReceipts: first.mediaUpload!.receipts });
    expect(second).toMatchObject({ state: "verified", verified: true, mediaUpload: { total: 4, completed: 4 } });
    expect(fetchMock).toHaveBeenCalledTimes(4);
  } finally {
    if (previous === undefined) delete process.env.SHEIN_OPENAPI_MEDIA_BATCH_SIZE;
    else process.env.SHEIN_OPENAPI_MEDIA_BATCH_SIZE = previous;
  }
});

test("queryPublishQuota 查询店铺可发布额度并解析返回值", async () => {
  const calls: Array<{ url: string; body: string }> = [];
  const fetchMock = vi.fn(async (url, init) => {
    calls.push({ url: String(url), body: String(init?.body ?? "") });
    return okJson({
      code: "0",
      info: {
        isControlled: true,
        totalQuota: 232,
        availableQuota: 221,
        usedCount: 11,
      },
    });
  }) as unknown as typeof fetch;

  const client = makeTestClient(fetchMock);
  await expect(client.queryPublishQuota(testCreds)).resolves.toEqual({
    isControlled: true,
    totalQuota: 232,
    availableQuota: 221,
    usedCount: 11,
  });
  expect(calls[0]?.url).toContain("/open-api/goods-publish-quotas/detail");
  expect(JSON.parse(calls[0]!.body)).toEqual({});
});

test("loadCategoryTree 在短暂 fetch failed 网络异常后自动重试并成功", async () => {
  let attempts = 0;
  const fetchMock = vi.fn(async (url) => {
    expect(String(url)).toContain("/open-api/goods/query-category-tree");
    attempts += 1;
    if (attempts === 1) throw new TypeError("fetch failed");
    return okJson({
      code: "0",
      info: {
        data: [
          {
            category_id: 8735,
            category_name: "Ballet Flats",
            parent_category_id: 0,
            product_type_id: 42,
            last_category: true,
          },
        ],
      },
    });
  }) as unknown as typeof fetch;

  const client = makeTestClient(fetchMock);
  const result = await client.runPublicationStep(testCreds, {
    attemptId: "att-cat-retry",
    platformStoreId: "GS0000001",
    storeId: "store-1",
    categoryId: "8735",
    productCode: "ITEM-CAT-RETRY",
    submissionMode: "automatic",
    step: "attributes",
    revisionId: "rev-1",
    content: {},
  });
  expect(result).toMatchObject({ state: "verified", verified: true });
  expect(attempts).toBe(2);
});
