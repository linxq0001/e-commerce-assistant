import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test, vi } from "vitest";
import {
  commandTimeoutDefaultMs,
  createZiniaoCommandRunner,
  createZiniaoStoreAdapter,
  fillCn46DraftStockScript,
  listOnlineProductsScript,
  prepareCn46BackfillScript,
  readAttributeTemplatesScript,
  readCategoryCatalogScript,
  readOnlineProductScript,
  readRulesScript,
  verifyCn46BackfillScript,
  ziniaoCliTimeoutDefaultMs,
  type ZiniaoCommandRunner,
} from "../src/ziniao-browser.js";
import { browserTargetIdentityScript, createBoundPageRunner } from "../src/ziniao-bound-page-runner.js";
import { resolveZiniaoCliTimeoutMs } from "../src/ziniao-cli.js";
import { StoreRequestError } from "../src/stores.js";

const temporaryDirectories: string[] = [];

const connectInput = {
  storeId: "store-1",
  platformStoreId: "GS10001",
  profileDirectory: "/unused",
  visible: true,
  externalStoreId: "zn-1",
  externalStoreName: "紫鸟女鞋一店",
};

/** 包装回读场景共用的一组值：620 g 与 28 × 18 × 11 cm，都明显不同于系统默认件重尺。 */
const packageEditorInput = {
  storeId: "store-1", platformStoreId: "GS10001", profileDirectory: "/unused",
  visible: false, externalStoreId: "zn-1", externalStoreName: "紫鸟女鞋一店",
  attemptId: "attempt-package-readback", categoryId: "women-shoes", submissionMode: "automatic" as const,
  revisionId: "revision-1", productCode: "PRODUCT-1",
};

const packageSnapshotContent = {
  skus: [
    { sourceSkuId: "s-1", enabled: true, storeSku: "SKU-1", price: { amount: "99" }, inventory: 0 },
    { sourceSkuId: "s-2", enabled: true, storeSku: "SKU-2", price: { amount: "99" }, inventory: 0 },
  ],
  package: { weightGrams: 620, dimensionsCm: { length: 28, width: 18, height: 11 } },
};

afterEach(async () => {
  await Promise.all(temporaryDirectories.splice(0).map((directory) =>
    rm(directory, { recursive: true, force: true })));
});

async function stubCli(script: string[]): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), "ziniao-cli-stub-"));
  temporaryDirectories.push(directory);
  const path = join(directory, "ziniao-cli");
  await writeFile(path, ["#!/bin/sh", ...script, ""].join("\n"));
  await chmod(path, 0o755);
  return path;
}

describe("Ziniao store browser adapter", () => {
  test("无议价单或议价单不可读时，不能把商品编辑页的成本当作平台核定价", async () => {
    const target = {
      spu: "SPU-1", productCode: "PRODUCT-1", submittedAt: "2026-12-13T06:00:00Z",
      warehouse: "零界限-美东JFK", requiresQuote: true, pads: [],
      galleries: [{ color: "红色", platformImageIds: ["/original"] }],
      skus: [{ storeSku: "SKU-1", color: "红色", size: 35, priceCents: 2000, inventory: 1 }],
    };
    const run = vi.fn(async (args: string[]) => {
      if (args[1] === "visit") {
        if (args.some((arg) => arg.includes("skc_name="))) throw new Error("Negotiation page unavailable");
        return { ok: true, data: { targetId: "target-1" } };
      }
      const script = args[args.indexOf("--script") + 1] ?? "";
      if (script.includes("const quoteSkcs")) {
        if (script.includes('const page = "待上线"')) return pageResult({ spu: target.spu, pendingListing: true });
        return pageResult({ spu: target.spu, quoteStatus: "accepted",
          ...(script.includes('"quoteTicketId":"ticket"') ? { quoteSkcs: ["SKC-RED"] } : {}),
        });
      }
      if (script.includes("data-commerce-first-listing-tab")) return pageResult({ found: !script.includes('["已上架"]') });
      if (script.includes("skuMatchesOriginal")) return pageResult({ confirmedProduct: true, approvedQuoteCents: 2700 });
      return pageResult({ url: "https://sellerhub.shein.com/", bodyText: "GS10001" });
    });
    const adapter = createZiniaoStoreAdapter({ run }, { identityWaitMs: 0 });

    const unavailable = await adapter.observeFirstListing!(connectInput, { ...target, quoteTicketId: "ticket" });
    expect(unavailable).toMatchObject({ quoteBlockedReason: expect.any(String) });
    expect(unavailable).not.toHaveProperty("quoteCents");
    const withoutTicket = await adapter.observeFirstListing!(connectInput, target);
    expect(withoutTicket).toMatchObject({ quoteStatus: "accepted" });
    expect(withoutTicket).not.toHaveProperty("quoteCents");
  });

  test("does not click a quote ticket when another ticket already has the opposite outcome", async () => {
    const target = {
      spu: "SPU-1", productCode: "PRODUCT-1", submittedAt: "2026-12-13T06:00:00Z",
      warehouse: "零界限-美东JFK", quoteTicketId: "ticket-red", pads: [], galleries: [],
      skus: ["红色", "白色"].map((color) => ({ storeSku: color, color, size: 35, priceCents: 2000, inventory: 1 })),
    };
    let url = "https://sellerhub.shein.com/";
    const run = vi.fn(async (args: string[]) => {
      if (args[1] === "visit") {
        url = args[args.indexOf("--url") + 1]!;
        return { ok: true, data: { targetId: "target-1" } };
      }
      const script = args[args.indexOf("--script") + 1] ?? "";
      if (script.includes("const infoColumn")) {
        const skc = new URLSearchParams(url.split("?")[1]).get("skc_name");
        const isRed = skc === "SKC-RED";
        return pageResult({ spu: target.spu, skc, id: isRed ? "ticket-red" : "ticket-white",
          color: isRed ? "红色" : "白色", status: isRed ? "actionable" : "rejected",
          items: [{ skuId: isRed ? "sku-red" : "sku-white", size: 35, amountCents: 2700 }],
        });
      }
      if (script.includes("const quoteSkcs")) return pageResult({ spu: target.spu, quoteSkcs: ["SKC-RED", "SKC-WHITE"] });
      if (script.includes("data-commerce-first-listing-tab")) return pageResult({ found: true });
      return pageResult({ url, bodyText: "GS10001" });
    });
    const adapter = createZiniaoStoreAdapter({ run }, { identityWaitMs: 0 });

    await expect(adapter.applyFirstListing!(connectInput, target, "accept_quote", 2700)).resolves.toBe("not_applied");
    const calls = run.mock.calls.map(([args]) => args);
    expect(calls.filter((args) => args[1] === "visit" && args.some((arg) => arg.includes("skc_name=")))).toHaveLength(2);
    expect(calls.some((args) => args[1] === "click")).toBe(false);
  });

  test("keeps the target returned by page visit when another store tab is also open", async () => {
    const calls: string[][] = [];
    const commands = {
      run: vi.fn(async (args: string[]) => {
        calls.push(args);
        const targetId = args.includes("--target-id")
          ? args[args.indexOf("--target-id") + 1]
          : calls.length === 1 ? "target-editor" : "target-list";
        return {
          ok: true,
          data: {
            targetId,
            result: JSON.stringify({ url: "https://sellerhub.shein.com/", bodyText: "GS10001" }),
          },
        };
      }),
    };
    const runner = createBoundPageRunner(commands);

    await runner.run([
      "page", "exec", "--store-id", "store-1", "--script", browserTargetIdentityScript(),
    ]);
    await runner.run([
      "page", "visit", "--store-id", "store-1", "--url", "https://sellerhub.shein.com/#/spmp/commdities/list",
    ]);
    await runner.run([
      "page", "exec", "--store-id", "store-1", "--script", browserTargetIdentityScript(),
    ]);

    expect(calls[1]).toContain("target-editor");
    expect(calls[2]).toContain("target-editor");
    expect(calls[2]).not.toContain("target-list");
  });

  test("waits for a replacement target when rediscovery briefly reports TARGET_NOT_FOUND", async () => {
    let discoveryCount = 0;
    const commands = {
      run: vi.fn(async (args: string[]) => {
        const script = String(args[args.indexOf("--script") + 1] ?? "");
        const targetId = args[args.indexOf("--target-id") + 1];
        const isDiscovery = script === browserTargetIdentityScript();
        if (isDiscovery) {
          discoveryCount += 1;
          if (discoveryCount === 2) {
            throw new StoreRequestError(
              "ziniao_cli_failed",
              "ZClaw 工具调用失败 [TARGET_NOT_FOUND]: Browser target was not found",
              409,
            );
          }
          return pageEnvelope(
            { url: "https://sellerhub.shein.com/", bodyText: "GS10001" },
            discoveryCount === 1 ? "target-old" : "target-new",
          );
        }
        if (targetId === "target-old") {
          throw new StoreRequestError(
            "ziniao_cli_failed",
            "ZClaw 工具调用失败 [TARGET_NOT_FOUND]: Browser target was not found",
            409,
          );
        }
        return pageEnvelope({ ok: true }, targetId);
      }),
    };
    const runner = createBoundPageRunner(commands);

    await runner.run([
      "page", "exec", "--store-id", "store-1", "--script", browserTargetIdentityScript(),
    ]);

    await expect(runner.run([
      "page", "exec", "--store-id", "store-1", "--script", "JSON.stringify({ok:true})",
    ])).resolves.toMatchObject({ data: { targetId: "target-new" } });
    expect(discoveryCount).toBe(3);
  });

  test("builds syntactically valid CN46 maintenance scripts around stable product identities", () => {
    const plan = {
      spu: "SPU-1",
      itemCode: "ITEM-1",
      sourceSize: "CN32" as const,
      targetSize: "CN46" as const,
      colors: [{
        color: "黑色",
        skc: "SKC-1",
        price: "18.20",
        package: {
          weightGrams: 420,
          dimensionsCm: { length: 30, width: 18, height: 11 },
          unit: "cm" as const,
        },
        warehouse: { name: "西仓", inventory: 1 as const },
      }],
    };
    const list = listOnlineProductsScript();
    const read = readOnlineProductScript(plan.spu, plan.itemCode);
    const prepare = prepareCn46BackfillScript(plan);
    const verify = verifyCn46BackfillScript(plan);

    for (const script of [list, read, prepare, verify]) {
      expect(() => new Function(script)).not.toThrow();
    }
    expect(list).toContain("main.shein-components_layout_layoutContent-3i46e");
    expect(list).toContain("products.size === expectedCount");
    expect(list).toContain("onlineCountMatch");
    expect(read).toContain("/spmp/product/get_product_detail");
    expect(read).toContain("/spmp/inventory/query_merchant_warehouse");
    expect(read).toContain("\\/commoditiesInfo\\/edit\\/");
    expect(read).not.toContain("\u0000");
    expect(read).toContain("请选择或自定义");
    expect(prepare).toContain(".package_info");
    expect(prepare).toContain("JSON.parse(await");
    expect(prepare).toContain("bottomStable");
    expect(prepare).toContain("sizeUnit");
    expect(prepare).not.toContain(".supplier_info");
    expect(verify).toContain("/spmp/product/inventory/query");
    expect(verify).toContain("/spmp/product/get_product_detail");
    expect(verify).toContain("target.warehouse.name");
    expect(prepare).not.toContain("脚长");
    expect(prepare).not.toContain("鞋内长");
  });

  test("dispatches scroll events so every color in the virtual package table is filled", async () => {
    const plan = {
      spu: "SPU-1",
      itemCode: "ITEM-1",
      sourceSize: "CN32" as const,
      targetSize: "CN46" as const,
      colors: [
        cn46Color("黑色", "SKC-BLACK"),
        cn46Color("银色", "SKC-SILVER"),
      ],
    };
    class FakeInput {
      private currentValue = "";
      get value() { return this.currentValue; }
      set value(value: string) { this.currentValue = value; }
      dispatchEvent() { return true; }
    }
    class FakeEvent {
      constructor(readonly type: string) {}
    }
    const input = () => new FakeInput();
    const row = (color: string, skc: string) => {
      const inputs = [input(), input(), input(), input()];
      return {
        innerText: `${color} SKC: ${skc} CN46`,
        children: [
          { innerText: `${color} SKC: ${skc}` },
          { innerText: "CN46" },
        ],
        querySelector: (selector: string) => {
          if (selector.includes("weight")) return inputs[0];
          if (selector.includes('placeholder^="长"')) return inputs[1];
          if (selector.includes('placeholder^="宽"')) return inputs[2];
          if (selector.includes('placeholder^="高"')) return inputs[3];
          if (selector.includes("sizeUnit")) return { innerText: "cm" };
          return null;
        },
      };
    };
    let rows = [row("黑色", "SKC-BLACK")];
    const scroller = {
      scrollHeight: 1_000,
      clientHeight: 500,
      scrollTop: 0,
      getAttribute: (name: string) => name === "data-soui-role" ? "scroll" : null,
      dispatchEvent: (event: FakeEvent) => {
        if (event.type === "scroll" && scroller.scrollTop > 0) {
          rows = [row("银色", "SKC-SILVER")];
        }
        return true;
      },
    };
    const root = {
      scrollHeight: 0,
      clientHeight: 0,
      querySelectorAll: (selector: string) => selector === "*" ? [scroller] : rows,
    };
    const sizeGroup = {
      querySelectorAll: () => [{
        querySelector: () => ({ getAttribute: () => "CN46" }),
      }],
    };
    vi.stubGlobal("HTMLInputElement", FakeInput);
    vi.stubGlobal("Event", FakeEvent);
    vi.stubGlobal("document", {
      querySelector: (selector: string) => selector === ".package_info" ? root : null,
      querySelectorAll: (selector: string) => selector.includes("specValues") ? [sizeGroup] : [],
    });

    try {
      const result = await new Function(`return ${prepareCn46BackfillScript(plan)}`)();
      expect(JSON.parse(result)).toEqual({ ok: true, missing: [] });
    } finally {
      vi.unstubAllGlobals();
    }
  });

  test("accepts complete CN46 package values when the virtual table cannot confirm its bottom", async () => {
    const plan = {
      spu: "SPU-1",
      itemCode: "ITEM-1",
      sourceSize: "CN32" as const,
      targetSize: "CN46" as const,
      colors: [cn46Color("黑色", "SKC-BLACK")],
    };
    class FakeInput {
      private currentValue = "";
      get value() { return this.currentValue; }
      set value(value: string) { this.currentValue = value; }
      dispatchEvent() { return true; }
    }
    class FakeEvent {
      constructor(readonly type: string) {}
    }
    const inputs = [new FakeInput(), new FakeInput(), new FakeInput(), new FakeInput()];
    const row = {
      innerText: "黑色 SKC: SKC-BLACK CN46",
      children: [
        { innerText: "黑色 SKC: SKC-BLACK" },
        { innerText: "CN46" },
      ],
      querySelector: (selector: string) => {
        if (selector.includes("weight")) return inputs[0];
        if (selector.includes('placeholder^="长"')) return inputs[1];
        if (selector.includes('placeholder^="宽"')) return inputs[2];
        if (selector.includes('placeholder^="高"')) return inputs[3];
        if (selector.includes("sizeUnit")) return { innerText: "cm" };
        return null;
      },
    };
    const scroller = {
      scrollHeight: 1_000,
      clientHeight: 500,
      get scrollTop() { return 0; },
      set scrollTop(_value: number) {},
      getAttribute: (name: string) => name === "data-soui-role" ? "scroll" : null,
      dispatchEvent: () => true,
    };
    const root = {
      scrollHeight: 0,
      clientHeight: 0,
      querySelectorAll: (selector: string) => selector === "*" ? [scroller] : [row],
    };
    const sizeGroup = {
      querySelectorAll: () => [{
        querySelector: () => ({ getAttribute: () => "CN46" }),
      }],
    };
    vi.stubGlobal("HTMLInputElement", FakeInput);
    vi.stubGlobal("Event", FakeEvent);
    vi.stubGlobal("document", {
      querySelector: (selector: string) => selector === ".package_info" ? root : null,
      querySelectorAll: (selector: string) => selector.includes("specValues") ? [sizeGroup] : [],
    });

    try {
      const result = await new Function(`return ${prepareCn46BackfillScript(plan)}`)();
      expect(JSON.parse(result)).toEqual({ ok: true, missing: [] });
    } finally {
      vi.unstubAllGlobals();
    }
  });

  test("confirms complete CN46 stock when the inventory table cannot confirm its bottom", async () => {
    const plan = {
      spu: "SPU-1",
      itemCode: "ITEM-1",
      sourceSize: "CN32" as const,
      targetSize: "CN46" as const,
      colors: [cn46Color("黑色", "SKC-BLACK")],
    };
    class FakeInput {
      private currentValue = "";
      get value() { return this.currentValue; }
      set value(value: string) { this.currentValue = value; }
      dispatchEvent() { return true; }
    }
    class FakeEvent {
      constructor(readonly type: string) {}
    }
    const input = new FakeInput();
    let modalWidth = 500;
    const edit = { textContent: "编辑库存", click: () => undefined };
    const supplierRow = {
      innerText: "黑色 SKC: SKC-BLACK CN46",
      children: [
        { innerText: "黑色 SKC: SKC-BLACK" },
        { innerText: "CN46" },
      ],
      querySelectorAll: () => [edit],
    };
    const stockRow = {
      innerText: "黑色 SKC: SKC-BLACK CN46 西仓",
      children: [
        { innerText: "黑色 SKC: SKC-BLACK" },
        { innerText: "CN46" },
        { innerText: "西仓" },
      ],
      querySelector: () => input,
    };
    const scroller = {
      scrollHeight: 1_000,
      clientHeight: 500,
      get scrollTop() { return 0; },
      set scrollTop(_value: number) {},
      getAttribute: (name: string) => name === "data-soui-role" ? "scroll" : null,
      dispatchEvent: () => true,
    };
    const supplierRoot = {
      scrollHeight: 0,
      clientHeight: 0,
      querySelectorAll: (selector: string) => selector === "*" ? [] : [supplierRow],
    };
    const modal = {
      get offsetWidth() { return modalWidth; },
      offsetHeight: 0,
      scrollHeight: 0,
      clientHeight: 0,
      querySelectorAll: (selector: string) => {
        if (selector === "*") return [scroller];
        if (selector === "tbody tr") return [stockRow];
        if (selector === "button") {
          return [{ textContent: "确定", disabled: false, click: () => { modalWidth = 0; } }];
        }
        return [];
      },
    };
    vi.stubGlobal("HTMLInputElement", FakeInput);
    vi.stubGlobal("Event", FakeEvent);
    vi.stubGlobal("document", {
      querySelector: (selector: string) => selector === ".supplier_info" ? supplierRoot : null,
      querySelectorAll: (selector: string) => selector === ".so-modal-panel" ? [modal] : [],
    });

    try {
      const result = await new Function(`return ${fillCn46DraftStockScript(plan)}`)();
      expect(JSON.parse(result)).toEqual({ ok: true, missing: [] });
    } finally {
      vi.unstubAllGlobals();
    }
  });

  test("reads every online product after the product list renders more rows on scroll", async () => {
    const product = (spu: string, itemCode: string) => ({
      children: [],
      innerText: `Product ${spu}\nSPU： ${spu}\n货号： ${itemCode}`,
      textContent: `Product ${spu} SPU： ${spu} 货号： ${itemCode}`,
    });
    let rendered = [product("SPU-1", "ITEM-1")];
    const scroller = {
      scrollHeight: 2_000,
      clientHeight: 500,
      scrollTop: 0,
      dispatchEvent: () => {
        rendered = [product("SPU-1", "ITEM-1"), product("SPU-2", "ITEM-2")];
        return true;
      },
    };
    vi.stubGlobal("Event", class { constructor(readonly type: string) {} });
    vi.stubGlobal("document", {
      body: { innerText: "已上架2 共2条" },
      scrollingElement: scroller,
      querySelector: (selector: string) => selector.includes("LAYOUT_CONTENT") ? scroller : null,
      querySelectorAll: (selector: string) => selector === "#LAYOUT_CONTENT *" ? rendered : [],
    });

    try {
      const result = await new Function(`return ${listOnlineProductsScript()}`)();
      expect(JSON.parse(result)).toMatchObject({
        ok: true,
        expectedCount: 2,
        items: [
          { spu: "SPU-1", itemCode: "ITEM-1" },
          { spu: "SPU-2", itemCode: "ITEM-2" },
        ],
      });
    } finally {
      vi.unstubAllGlobals();
    }
  });

  test("selects the largest page size and follows pagination until every online product is read", async () => {
    const product = (spu: string, itemCode: string) => ({
      children: [],
      innerText: `SPU： ${spu}\n货号： ${itemCode}`,
      textContent: `SPU： ${spu} 货号： ${itemCode}`,
    });
    let page = 0;
    let pageSizeOpen = false;
    let largestPageSizeSelected = false;
    let nextClicks = 0;
    const pages = [
      [product("SPU-1", "ITEM-1"), product("SPU-2", "ITEM-2")],
      [product("SPU-3", "ITEM-3")],
    ];
    const pageSize = {
      textContent: "20 条/页",
      click: () => { pageSizeOpen = true; },
    };
    const option = (size: number) => ({
      textContent: `${size} 条/页`, offsetWidth: 100, offsetHeight: 30,
      click: () => { if (size === 100) largestPageSizeSelected = true; pageSizeOpen = false; },
    });
    const next = {
      textContent: "下一页",
      className: "pagination-next",
      get disabled() { return page >= pages.length - 1; },
      getAttribute: () => null,
      click: () => { page += 1; nextClicks += 1; },
    };
    const container = {
      scrollHeight: 500,
      clientHeight: 500,
      scrollTop: 0,
      dispatchEvent: () => true,
    };
    vi.stubGlobal("Event", class { constructor(readonly type: string) {} });
    vi.stubGlobal("document", {
      body: { innerText: "已上架 3 共 3 条" },
      scrollingElement: container,
      querySelector: (selector: string) => selector.includes("LAYOUT_CONTENT") ? container : null,
      querySelectorAll: (selector: string) => {
        if (selector === "#LAYOUT_CONTENT *") return pages[page];
        if (selector === '.so-select-inner,[class*="select"]') return [pageSize];
        if (selector === '.so-select-option,[role="option"]') return pageSizeOpen ? [option(50), option(100)] : [];
        if (selector === 'button,[role="button"],li') return [next];
        if (selector === "button,li,span,div") return [next];
        return [];
      },
    });

    try {
      const result = await new Function(`return ${listOnlineProductsScript()}`)();
      expect(JSON.parse(result)).toMatchObject({
        ok: true,
        expectedCount: 3,
        items: [
          { spu: "SPU-1", itemCode: "ITEM-1" },
          { spu: "SPU-2", itemCode: "ITEM-2" },
          { spu: "SPU-3", itemCode: "ITEM-3" },
        ],
      });
      expect(largestPageSizeSelected).toBe(true);
      expect(nextClicks).toBe(1);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  test("reads every online product from the SHEIN list API even when the API caps each response", async () => {
    const products = Array.from({ length: 49 }, (_, index) => ({
      spu_name: `SPU-${index + 1}`,
      product_name_multi: `Product ${index + 1}`,
      skc_info_list: [{ supplier_code: `ITEM-${index + 1}` }],
    }));
    const requests: Array<{ page: number; body: Record<string, unknown> }> = [];
    vi.stubGlobal("document", {
      body: { innerText: "已上架 49 共 49 条" },
      querySelectorAll: () => [],
      querySelector: () => null,
      scrollingElement: null,
    });
    vi.stubGlobal("fetch", vi.fn(async (path: string, init?: RequestInit) => {
      const page = Number(new URL(path, "https://sellerhub.shein.com").searchParams.get("page_num"));
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      requests.push({ page, body });
      const offset = (page - 1) * 30;
      return {
        ok: true,
        json: async () => ({
          code: "0",
          info: { data: products.slice(offset, offset + 30), meta: { count: products.length } },
        }),
      };
    }));

    try {
      const result = await new Function(`return ${listOnlineProductsScript()}`)();
      expect(JSON.parse(result)).toMatchObject({
        ok: true,
        expectedCount: 49,
        items: [
          { spu: "SPU-1", itemCode: "ITEM-1", title: "Product 1" },
          ...Array.from({ length: 47 }, (_, index) => ({
            spu: `SPU-${index + 2}`,
            itemCode: `ITEM-${index + 2}`,
            title: `Product ${index + 2}`,
          })),
          { spu: "SPU-49", itemCode: "ITEM-49", title: "Product 49" },
        ],
      });
      expect(requests).toEqual([
        { page: 1, body: expect.objectContaining({ shelf_type: "ON_SHELF" }) },
        { page: 2, body: expect.objectContaining({ shelf_type: "ON_SHELF" }) },
      ]);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  test("reads released CN32 source data from SHEIN detail APIs without treating the add-color control as a color", async () => {
    const item = (innerText: string) => ({ innerText });
    const groups = [
      { querySelectorAll: () => [item("黑色"), item("银色"), item("请选择或自定义")] },
      { querySelectorAll: () => [item("CN32"), item("CN36"), item("请选择")] },
    ];
    vi.stubGlobal("document", {
      body: { innerText: "商品审核已通过" },
      querySelectorAll: (selector: string) => selector.includes("specValues") ? groups : [],
      querySelector: (selector: string) => selector === 'input[name="supplier_code"]'
        ? { value: "ITEM-1" } : null,
    });
    vi.stubGlobal("location", {
      href: "https://sellerhub.shein.com/#/spmp/commoditiesInfo/edit/SPU-1?last_page=page_commodities_list",
    });
    vi.stubGlobal("fetch", vi.fn(async (path: string) => ({
      ok: true,
      status: 200,
      json: async () => path.includes("query_merchant_warehouse") ? {
        code: "0",
        info: { data: [
          { warehouse_code: "WEST", warehouse_name: "西仓" },
          { warehouse_code: "EAST", warehouse_name: "东仓" },
        ] },
      } : {
        code: "0",
        info: {
          spu_name: "SPU-1",
          supplier_code: "ITEM-1",
          is_publish: true,
          on_way_document: false,
          sale_attribute_sort_list: [
            { in_order_attribute_value_id_list: [101, 102] },
            { in_order_attribute_value_id_list: [32, 36] },
          ],
          skc_list: [
            releasedSkc(2, "SKC-SILVER", "19.00", [
              { merchant_warehouse_code: "EAST", inventory_num: 8 },
              { merchant_warehouse_code: "WEST", inventory_num: 8 },
            ]),
            releasedSkc(1, "SKC-BLACK", "18.20", [
              { merchant_warehouse_code: "WEST", inventory_num: 5 },
            ]),
          ],
        },
      },
    })));

    try {
      const raw = await new Function(`return ${readOnlineProductScript("SPU-1", "ITEM-1")}`)();
      expect(JSON.parse(raw)).toEqual({
        ok: true,
        spu: "SPU-1",
        itemCode: "ITEM-1",
        productStatus: "online",
        sizes: ["CN32", "CN36"],
        colors: [
          {
            color: "黑色", skc: "SKC-BLACK", status: "online",
            sizePackages: [
              { size: "CN32", package: { weightGrams: 420, dimensionsCm: { length: 30, width: 18, height: 11 }, unit: "cm" } },
              { size: "CN36", package: { weightGrams: 460, dimensionsCm: { length: 31, width: 19, height: 12 }, unit: "cm" } },
            ],
            cn32: {
              price: "18.20",
              package: { weightGrams: 420, dimensionsCm: { length: 30, width: 18, height: 11 }, unit: "cm" },
              warehouses: [{ name: "西仓", inventory: 5 }],
            },
          },
          {
            color: "银色", skc: "SKC-SILVER", status: "online",
            sizePackages: [
              { size: "CN32", package: { weightGrams: 420, dimensionsCm: { length: 30, width: 18, height: 11 }, unit: "cm" } },
              { size: "CN36", package: { weightGrams: 460, dimensionsCm: { length: 31, width: 19, height: 12 }, unit: "cm" } },
            ],
            cn32: {
              price: "19.00",
              package: { weightGrams: 420, dimensionsCm: { length: 30, width: 18, height: 11 }, unit: "cm" },
              warehouses: [{ name: "西仓", inventory: 8 }, { name: "东仓", inventory: 8 }],
            },
          },
        ],
      });
    } finally {
      vi.unstubAllGlobals();
    }
  });

  test("reads the size axis for a product with one color and one existing size", async () => {
    const item = (innerText: string) => ({ innerText });
    const groups = [
      { querySelectorAll: () => [item("黑色"), item("请选择或自定义")] },
      { querySelectorAll: () => [item("CN32"), item("请选择")] },
    ];
    vi.stubGlobal("document", {
      body: { innerText: "商品审核已通过" },
      querySelectorAll: (selector: string) => selector.includes("specValues") ? groups : [],
      querySelector: (selector: string) => selector === 'input[name="supplier_code"]'
        ? { value: "ITEM-ONE" } : null,
    });
    vi.stubGlobal("location", {
      href: "https://sellerhub.shein.com/#/spmp/commoditiesInfo/edit/SPU-ONE?last_page=page_commodities_list",
    });
    vi.stubGlobal("fetch", vi.fn(async (path: string) => ({
      ok: true,
      status: 200,
      json: async () => path.includes("query_merchant_warehouse") ? {
        code: "0",
        info: { data: [{ warehouse_code: "WEST", warehouse_name: "西仓" }] },
      } : {
        code: "0",
        info: {
          spu_name: "SPU-ONE",
          supplier_code: "ITEM-ONE",
          is_publish: true,
          on_way_document: false,
          sale_attribute_sort_list: [
            { in_order_attribute_value_id_list: [101] },
            { in_order_attribute_value_id_list: [32] },
          ],
          skc_list: [{
            sort: 1,
            skc_name: "SKC-ONE",
            sku_list: [{
              mall_state: 1,
              sale_attribute_list: [{ attribute_value_id: 101 }, { attribute_value_id: 32 }],
              cost_info: { cost_price: "18.20" },
              weight: "420",
              length: "30",
              width: "18",
              height: "11",
              length_unit: "cm",
              stock_info_list: [{ merchant_warehouse_code: "WEST", inventory_num: 5 }],
            }],
          }],
        },
      },
    })));

    try {
      const raw = await new Function(`return ${readOnlineProductScript("SPU-ONE", "ITEM-ONE")}`)();
      expect(JSON.parse(raw)).toMatchObject({
        ok: true,
        colors: [{
          color: "黑色",
          skc: "SKC-ONE",
          status: "online",
          sizePackages: [{
            size: "CN32",
            package: {
              weightGrams: 420,
              dimensionsCm: { length: 30, width: 18, height: 11 },
              unit: "cm",
            },
          }],
        }],
      });
    } finally {
      vi.unstubAllGlobals();
    }
  });

  test("verifies persisted CN46 price, package data, warehouse inventory, and product status from SHEIN APIs", async () => {
    const plan = {
      spu: "SPU-1",
      itemCode: "ITEM-1",
      sourceSize: "CN32" as const,
      targetSize: "CN46" as const,
      colors: [{
        color: "黑色", skc: "SKC-1", price: "18.20",
        package: {
          weightGrams: 420,
          dimensionsCm: { length: 30, width: 18, height: 11 },
          unit: "cm" as const,
        },
        warehouse: { name: "西仓", inventory: 1 as const },
      }],
    };
    vi.stubGlobal("fetch", vi.fn(async (path: string) => ({
      ok: true,
      status: 200,
      json: async () => path.includes("inventory/query") ? {
        code: "0",
        info: {
          skc_info: [{
            skc_name: "SKC-1",
            sku_info: [{
              sku_code: "SKU-46",
              sale_name_info: [{ sale_name: "CN46" }],
              inventory_info: [{ merchant_warehouse_name: "西仓", inventory_quantity: 1 }],
            }],
          }],
        },
      } : {
        code: "0",
        info: {
          is_publish: true,
          on_way_document: false,
          skc_list: [{
            skc_name: "SKC-1",
            sku_list: [{
              sku_code: "SKU-46",
              cost_info: { cost_price: "18.20" },
              weight: "420",
              length: "30",
              width: "18",
              height: "11",
              length_unit: "cm",
            }],
          }],
        },
      },
    })));

    try {
      const raw = await new Function(`return ${verifyCn46BackfillScript(plan)}`)();
      expect(JSON.parse(raw)).toMatchObject({
        ok: true,
        cn46Ready: true,
        stockReady: true,
        productStatus: "online",
        mismatches: [],
        observed: [{
          color: "黑色",
          skc: "SKC-1",
          price: "18.20",
          package: ["420", "30", "18", "11", "cm"],
          warehouse: { name: "西仓", inventory: 1 },
        }],
      });
    } finally {
      vi.unstubAllGlobals();
    }
  });

  test("runs CN46 maintenance against the bound target and maps the review receipt", async () => {
    const plan = {
      spu: "SPU-1",
      itemCode: "ITEM-1",
      sourceSize: "CN32" as const,
      targetSize: "CN46" as const,
      colors: [{
        color: "黑色", skc: "SKC-1", price: "18.20",
        package: {
          weightGrams: 420,
          dimensionsCm: { length: 30, width: 18, height: 11 },
          unit: "cm" as const,
        },
        warehouse: { name: "西仓", inventory: 1 as const },
      }],
    };
    const scripts: string[] = [];
    let sizeAdded = false;
    let sizeSelectionAttempts = 0;
    const run = vi.fn(async (args: string[]) => {
      const script = String(args[args.indexOf("--script") + 1] ?? "");
      if (script) scripts.push(script);
      if (args[0] === "store") return { ok: true, data: { reused: false } };
      if (args[0] === "automation") {
        sizeSelectionAttempts += 1;
        sizeAdded = sizeSelectionAttempts > 1;
        return { ok: true, data: { executed: sizeAdded, failedAt: sizeAdded ? undefined : 2 } };
      }
      if (args[1] === "click") {
        throw new Error("ELEMENT_NOT_INTERACTABLE after native mouse event");
      }
      if (args[1] === "visit" || args[1] === "input" || args[1] === "click") {
        return { ok: true, data: { targetId: "target-1" } };
      }
      if (script.includes("/spmp/product/get_product_detail") && script.includes("query_merchant_warehouse")) {
        return pageResult(maintenanceSource(plan));
      }
      if (script.includes("const values = new Map") && script.includes("stock-modal-still-open")) {
        return pageResult({ ok: true, missing: [] });
      }
      if (script.includes("input[type=\"checkbox\"]")) {
        return pageResult({ ok: true, marked: true, selected: sizeAdded });
      }
      if (script.includes("added: true, sizes")) {
        return pageResult({ ok: true, added: sizeAdded, sizes: sizeAdded ? ["cn32", "cn46"] : ["cn32"] });
      }
      const editResult = cn46EditFlowResult(script, plan);
      if (editResult) return pageResult(editResult);
      if (script.includes("data-commerce-assistant-cn46-submit")) return pageResult({ ready: true });
      if (script.includes("document.body?.innerText")) {
        return pageResult({
          url: "https://sellerhub.shein.com/#/spmp/commoditiesInfo",
          bodyText: "GS10001 提交成功，等待审核中",
        });
      }
      return pageResult({
        url: "https://sellerhub.shein.com/#/spmp/commoditiesInfo",
        bodyText: "GS10001",
      });
    });
    const adapter = createZiniaoStoreAdapter({ run }, { identityWaitMs: 0 });

    await expect(adapter.submitCn46Backfill!({
      ...connectInput,
      plan,
    })).resolves.toMatchObject({ state: "reviewing", reason: "提交成功，等待审核中" });
    expect(run.mock.calls.some(([args]) => args[0] === "page" && args[1] === "input"
      && args.includes("[data-commerce-assistant-cn46-supply-price]") && args.includes("18.20"))).toBe(true);
    expect(scripts.some((script) => script.includes('const action = "all-colors"'))).toBe(true);
    expect(run.mock.calls.some(([args]) => args.includes("[data-commerce-assistant-cn46-supply-color]"))).toBe(false);
    expect(scripts.some((script) => script.includes("const verifyOnly = false")
      && script.includes("const sizeState = JSON.parse"))).toBe(true);
    expect(scripts.some((script) => script.includes("mode: 'all-colors-cn46'"))).toBe(false);
    const stockInput = run.mock.calls.findIndex(([args]) => args[0] === "page" && args[1] === "exec"
      && String(args[args.indexOf("--script") + 1] ?? "").includes("stock-modal-still-open"));
    const submit = run.mock.calls.findIndex(([args]) => args[0] === "page" && args[1] === "click"
      && args.includes("[data-commerce-assistant-cn46-submit]"));
    expect(stockInput).toBeGreaterThan(-1);
    expect(submit).toBeGreaterThan(stockInput);
    expect(run.mock.calls.some(([args]) => args[0] === "page" && args[1] === "click"
      && args.includes("[data-commerce-assistant-cn46-popover-close]"))).toBe(true);
    expect(run.mock.calls.some(([args]) => args[0] === "page" && args[1] === "click"
      && args.includes("[data-commerce-assistant-cn46-size-picker]"))).toBe(true);
    expect(scripts.some((script) => script.includes('input[type="checkbox"]')
      && script.includes("checkbox.checked === true"))).toBe(true);
    expect(scripts.some((script) => script.includes("label.so-checkinput-checkbox-container")
      && script.includes("checkbox.checked === true"))).toBe(true);
    expect(scripts.some((script) => script.includes("checkbox.click()"))).toBe(false);
    const sizeSelection = run.mock.calls.find(([args]) => args[0] === "automation")?.[0];
    const sizeSelectionSteps = String(sizeSelection?.[sizeSelection.indexOf("--steps") + 1] ?? "");
    expect(sizeSelectionSteps).toContain('.so-list.so-hidable-show li[title=\\"中国码单码\\"]');
    expect(sizeSelectionSteps).toContain('"type":"wait_for_element"');
    expect(sizeSelectionSteps).toContain('label.so-checkinput-checkbox-container');
    expect(sizeSelectionSteps).toContain('"targetId":"target-1"');
    expect(sizeSelectionAttempts).toBe(2);
    expect(scripts.some((script) => script.includes("label === 'cn46'")
      && script.includes("label === 'cn46cn46'"))).toBe(true);
    expect(scripts.some((script) => script.includes('contenteditable="true"')
      && script.includes("const keyword = 'CN46'")
      && script.includes("InputEvent('input'"))).toBe(true);
    const sizeFilter = run.mock.calls.findIndex(([args]) => args[0] === "page" && args[1] === "exec"
      && String(args[args.indexOf("--script") + 1] ?? "").includes("filtered: true"));
    const clearedSizeFilter = run.mock.calls.findIndex(([args]) => args[0] === "page" && args[1] === "exec"
      && String(args[args.indexOf("--script") + 1] ?? "").includes("cleared: editable.textContent === ''"));
    const sizeGroup = run.mock.calls.findIndex(([args]) => args[0] === "automation");
    expect(sizeFilter).toBeGreaterThan(-1);
    expect(clearedSizeFilter).toBeGreaterThan(sizeFilter);
    expect(sizeGroup).toBeGreaterThan(clearedSizeFilter);
    expect(scripts.filter((script) => script.includes("const keyword = 'CN46'")
      && script.includes("InputEvent('input'"))).toHaveLength(1);
    expect(scripts.some((script) => script.includes("sizeGroup?.closest('ul')")
      && script.includes("groupList?.contains(element)"))).toBe(true);
    expect(scripts.some((script) => script.includes("getAttribute('title') || element.innerText"))).toBe(true);
    expect(run.mock.calls.some(([args]) => args[0] === "page" && args[1] === "click"
      && args.includes("[data-commerce-assistant-cn46-submit]") && args.includes("--wait-nav"))).toBe(true);
    expect(run.mock.calls.some(([args]) => args[0] === "page" && args[1] === "visit"
      && args.includes("https://sellerhub.shein.com/#/spmp/commoditiesInfo/edit/SPU-1?last_page=page_commodities_list")))
      .toBe(true);
    expect(scripts.some((script) => script.includes("SPU-1") && script.includes("ITEM-1"))).toBe(true);
    expect(scripts.some((script) => script.includes(".so-list .so-select-option")
      && script.includes("offsetWidth"))).toBe(true);
    for (const script of scripts) expect(() => new Function(script)).not.toThrow();
  });

  test("reuses the bound store page between CN46 product reads without reopening the seller home", async () => {
    const plan = {
      spu: "SPU-1", itemCode: "ITEM-1", sourceSize: "CN32" as const, targetSize: "CN46" as const,
      colors: [cn46Color("黑色", "SKC-1")],
    };
    const calls: string[][] = [];
    let opened = false;
    const run = vi.fn(async (args: string[]) => {
      calls.push(args);
      const script = String(args[args.indexOf("--script") + 1] ?? "");
      if (args[0] === "store") {
        opened = true;
        return { ok: true, data: { reused: false } };
      }
      if (args[1] === "visit") return pageResult({ navigated: true });
      if (script.includes("/spmp/product/get_product_detail")) {
        return pageResult(maintenanceSource(plan));
      }
      if (!opened) throw new Error("No running store window");
      return pageResult({ url: "https://sellerhub.shein.com/editor", bodyText: "GS10001" });
    });
    const adapter = createZiniaoStoreAdapter({ run }, { identityWaitMs: 0 });

    await adapter.readOnlineProduct!({ ...connectInput, spu: plan.spu, itemCode: plan.itemCode });
    await adapter.readOnlineProduct!({ ...connectInput, spu: plan.spu, itemCode: plan.itemCode });

    const opens = calls.filter((args) => args[0] === "store" && args[1] === "open");
    expect(opens).toHaveLength(1);
    expect(calls.filter((args) => args[0] === "page" && args[1] === "visit"
      && args.includes("https://sellerhub.shein.com/#/spmp/commoditiesInfo/edit/SPU-1?last_page=page_commodities_list")))
      .toHaveLength(2);
  });

  test("navigates an already-open blank store window before checking the maintenance login", async () => {
    const calls: string[][] = [];
    let navigated = false;
    const run = vi.fn(async (args: string[]) => {
      calls.push(args);
      const script = String(args[args.indexOf("--script") + 1] ?? "");
      if (args[0] === "store") return { ok: true, data: { reused: true } };
      if (args[1] === "visit") {
        navigated = true;
        return { ok: true, data: { targetId: "target-1" } };
      }
      if (script.includes("revisionId: document.documentElement.dataset")) {
        return pageResult(navigated
          ? { url: "https://sellerhub.shein.com/#/spmp/commdities/list", bodyText: "GS10001" }
          : { url: "about:blank", bodyText: "" });
      }
      if (script.includes("products.size === expectedCount")) {
        return pageResult({
          ok: true,
          expectedCount: 0,
          scannedAt: "2026-10-07T00:00:00.000Z",
          items: [],
        });
      }
      return pageResult({});
    });
    const adapter = createZiniaoStoreAdapter({ run }, { identityWaitMs: 0 });

    await expect(adapter.listOnlineProducts!(connectInput)).resolves.toMatchObject({
      expectedCount: 0,
      items: [],
    });
    expect(calls.some((args) => args[0] === "page" && args[1] === "visit"
      && args.includes("https://sellerhub.shein.com/#/spmp/commdities/list"))).toBe(true);
  });

  test("reopens and verifies an effective CN46 change before reporting success", async () => {
    const plan = {
      spu: "SPU-1", itemCode: "ITEM-1", sourceSize: "CN32" as const, targetSize: "CN46" as const,
      colors: [
        cn46Color("黑色", "SKC-1"),
        { ...cn46Color("银色", "SKC-2"), price: "19.30" },
      ],
    };
    let verified = 0;
    const calls: string[][] = [];
    const run = vi.fn(async (args: string[]) => {
      calls.push(args);
      const script = String(args[args.indexOf("--script") + 1] ?? "");
      if (args[0] === "store") return { ok: true, data: { reused: false } };
      if (args[0] === "automation") return { ok: true, data: { executed: true } };
      if (args[1] === "visit" || args[1] === "input" || args[1] === "click") return { ok: true, data: { targetId: "target-1" } };
      if (script.includes("/spmp/product/get_product_detail") && script.includes("query_merchant_warehouse")) {
        return pageResult(maintenanceSource(plan));
      }
      if (script.includes("const mismatches = []") && script.includes("/spmp/product/inventory/query")) {
        verified += 1;
        if (verified === 1) {
          return pageResult({
            ok: false,
            cn46Ready: true,
            stockReady: false,
            mismatches: ["黑色:stock"],
            ...maintenanceVerification(plan),
          });
        }
        return pageResult({
          ok: true,
          cn46Ready: true,
          stockReady: true,
          mismatches: [],
          ...maintenanceVerification(plan),
        });
      }
      const editResult = cn46EditFlowResult(script, plan);
      if (editResult) return pageResult(editResult);
      if (script.includes("data-commerce-assistant-cn46-submit")) return pageResult({ ready: true });
      if (script.includes("document.body?.innerText")) {
        return pageResult({ url: "https://sellerhub.shein.com/success", bodyText: "GS10001 修改成功" });
      }
      return pageResult({ url: "https://sellerhub.shein.com/editor", bodyText: "GS10001" });
    });
    const adapter = createZiniaoStoreAdapter({ run }, { identityWaitMs: 0 });

    await expect(adapter.submitCn46Backfill!({ ...connectInput, plan })).resolves.toMatchObject({
      state: "succeeded",
      reason: "平台确认修改成功。",
    });
    expect(verified).toBe(2);
    expect(calls.some((args) => String(args[args.indexOf("--script") + 1] ?? "")
      .includes("/spmp/product/inventory/update"))).toBe(true);
    expect(calls.some((args) => String(args[args.indexOf("--script") + 1] ?? "")
      .includes('const action = "color"'))).toBe(true);
    expect(calls.filter((args) => args[0] === "page" && args[1] === "input"
      && args.includes("[data-commerce-assistant-cn46-supply-price]")
      && (args.includes("18.20") || args.includes("19.30")))).toHaveLength(2);
    expect(calls.filter((args) => args[0] === "page" && args[1] === "visit")).toHaveLength(2);
  });

  test("reports an unknown result when receipt reading fails after the submit click", async () => {
    const plan = {
      spu: "SPU-1", itemCode: "ITEM-1", sourceSize: "CN32" as const, targetSize: "CN46" as const,
      colors: [{
        color: "黑色", skc: "SKC-1", price: "18.20",
        package: { weightGrams: 420, dimensionsCm: { length: 30, width: 18, height: 11 }, unit: "cm" as const },
        warehouse: { name: "西仓", inventory: 1 as const },
      }],
    };
    let submitted = false;
    const run = vi.fn(async (args: string[]) => {
      const script = String(args[args.indexOf("--script") + 1] ?? "");
      if (args[0] === "store") return { ok: true, data: { reused: false } };
      if (args[0] === "automation") return { ok: true, data: { executed: true } };
      if (args[1] === "visit" || args[1] === "input") return { ok: true, data: { targetId: "target-1" } };
      if (args[1] === "click") {
        if (args.includes("[data-commerce-assistant-cn46-submit]")) submitted = true;
        return { ok: true, data: { targetId: "target-1" } };
      }
      if (script.includes("/spmp/product/get_product_detail") && script.includes("query_merchant_warehouse")) {
        return pageResult(maintenanceSource(plan));
      }
      const editResult = cn46EditFlowResult(script, plan);
      if (editResult) return pageResult(editResult);
      if (script.includes("data-commerce-assistant-cn46-submit")) return pageResult({ ready: true });
      if (submitted && script.includes("bodyText:document.body?.innerText")) {
        throw new Error("receipt connection lost");
      }
      return pageResult({ url: "https://sellerhub.shein.com/editor", bodyText: "GS10001" });
    });
    const adapter = createZiniaoStoreAdapter({ run }, { identityWaitMs: 0 });

    await expect(adapter.submitCn46Backfill!({ ...connectInput, plan })).resolves.toEqual({
      state: "result_unknown",
      reason: "receipt connection lost",
    });
  });

  test("stops before writing when the final package source check no longer matches the plan", async () => {
    const plan = {
      spu: "SPU-1", itemCode: "ITEM-1", sourceSize: "CN32" as const, targetSize: "CN46" as const,
      colors: [{
        color: "黑色", skc: "SKC-1", price: "18.20",
        package: { weightGrams: 420, dimensionsCm: { length: 30, width: 18, height: 11 }, unit: "cm" as const },
        warehouse: { name: "西仓", inventory: 1 as const },
      }],
    };
    const scripts: string[] = [];
    const run = vi.fn(async (args: string[]) => {
      const script = String(args[args.indexOf("--script") + 1] ?? "");
      if (script) scripts.push(script);
      if (args[0] === "store") return { ok: true, data: { reused: false } };
      if (args[1] === "visit") return { ok: true, data: { targetId: "target-1" } };
      if (script.includes("/spmp/product/get_product_detail") && script.includes("query_merchant_warehouse")) {
        const source = maintenanceSource(plan);
        source.colors[0]!.cn32.package = {
          ...source.colors[0]!.cn32.package,
          weightGrams: 430,
        };
        return pageResult(source);
      }
      return pageResult({ url: "https://sellerhub.shein.com/editor", bodyText: "GS10001" });
    });
    const adapter = createZiniaoStoreAdapter({ run }, { identityWaitMs: 0 });

    await expect(adapter.submitCn46Backfill!({ ...connectInput, plan })).resolves.toEqual({
      state: "failed",
      reason: "提交前源数据不一致：黑色:包装",
    });
    expect(scripts.some((script) => script.includes("data-commerce-assistant-cn46-size-picker"))).toBe(false);
  });

  test("reads the rendered category tree without inventing categories", () => {
    const script = readCategoryCatalogScript();

    expect(script).toContain("[data-category-id]");
    expect(script).toContain("leaf:");
    expect(script).toContain("ok: categories.length > 0");
    // 先取页面内存里的完整类目树，再退回逐级展开 DOM。
    expect(script).toContain("__reactFiber$");
    expect(script).toContain("flattenTree");
    expect(script).toContain("truncated:");
    expect(() => new Function(script)).not.toThrow();
  });

  test("normalizes the live SHEIN category catalog through the adapter", async () => {
    const run = vi.fn()
      .mockRejectedValueOnce(new Error("No running store window"))
      .mockResolvedValueOnce({ ok: true, data: { reused: false } })
      .mockResolvedValueOnce(pageResult({
        url: "https://www.geiwohuo.com/#/oversea-home", bodyText: "GS10001",
      }))
      .mockResolvedValueOnce(pageResult({ url: "https://sellerhub.shein.com/#/spmc/commodities-category/followsales-pro/list" }))
      .mockResolvedValueOnce(pageResult({
        url: "https://sellerhub.shein.com/#/spmc/commodities-category/followsales-pro/list", bodyText: "GS10001",
      }))
      .mockResolvedValueOnce(pageResult({
        ok: true,
        categories: [
          {
            id: "1881", label: "女士平底单鞋", leaf: true,
            path: [{ label: "鞋子" }, { label: "女士鞋子" }, { id: "1881", label: "女士平底单鞋" }],
          },
          { id: "1882", label: "女士乐福鞋", leaf: true },
        ],
      }));
    const adapter = createZiniaoStoreAdapter({ run }, { loginWaitMs: 0 });

    await expect(adapter.readCategories!({
      storeId: "store-1",
      platformStoreId: "GS10001",
      profileDirectory: "/unused",
      visible: false,
      externalStoreId: "zn-1",
      externalStoreName: "紫鸟女鞋一店",
    })).resolves.toEqual({
      parserVersion: "shein-category-catalog-3",
      categories: [
        {
          id: "1881", label: "女士平底单鞋", leaf: true,
          path: [{ label: "鞋子" }, { label: "女士鞋子" }, { id: "1881", label: "女士平底单鞋" }],
        },
        { id: "1882", label: "女士乐福鞋", leaf: true },
      ],
    });
  });

  test("reads the category catalog from a window the user already opened", async () => {
    const run = vi.fn()
      .mockResolvedValueOnce(pageResult({
        url: "https://www.geiwohuo.com/#/oversea-home", bodyText: "GS10001",
      }))
      .mockResolvedValueOnce({ ok: true, data: { reused: true } })
      .mockResolvedValueOnce(pageResult({
        url: "https://www.geiwohuo.com/#/oversea-home", bodyText: "GS10001",
      }))
      .mockResolvedValueOnce(pageResult({ url: "https://sellerhub.shein.com/#/spmc/commodities-category/followsales-pro/list" }))
      .mockResolvedValueOnce(pageResult({
        url: "https://sellerhub.shein.com/#/spmc/commodities-category/followsales-pro/list", bodyText: "GS10001",
      }))
      .mockResolvedValueOnce(pageResult({
        ok: true,
        categories: [{ id: "1881", label: "女士乐福鞋", leaf: true }],
      }));
    const adapter = createZiniaoStoreAdapter({ run }, { loginWaitMs: 0 });

    await expect(adapter.readCategories!({
      storeId: "store-1",
      platformStoreId: "GS10001",
      profileDirectory: "/unused",
      visible: false,
      externalStoreId: "zn-1",
    })).resolves.toEqual({
      parserVersion: "shein-category-catalog-3",
      categories: [{ id: "1881", label: "女士乐福鞋", leaf: true }],
    });
  });

  test("fails the category catalog read when the publishing page exposes no tree", async () => {
    const run = vi.fn()
      .mockRejectedValueOnce(new Error("No running store window"))
      .mockResolvedValueOnce({ ok: true, data: { reused: false } })
      .mockResolvedValueOnce(pageResult({
        url: "https://www.geiwohuo.com/#/oversea-home", bodyText: "GS10001",
      }))
      .mockResolvedValueOnce({ ok: true, data: { navigated: true, targetId: "target-1" } })
      .mockResolvedValueOnce(pageResult({
        url: "https://sellerhub.shein.com/#/spmc/commodities-category/followsales-pro/list", bodyText: "GS10001",
      }))
      .mockResolvedValueOnce(pageResult({ ok: false, categories: [] }));
    const adapter = createZiniaoStoreAdapter({ run }, { loginWaitMs: 0 });

    await expect(adapter.readCategories!({
      storeId: "store-1",
      platformStoreId: "GS10001",
      profileDirectory: "/unused",
      visible: false,
      externalStoreId: "zn-1",
    })).rejects.toMatchObject({ code: "platform_category_catalog_unrecognized" });
  });

  test("renders every enumerated SHEIN product attribute as single-select", () => {
    const script = readRulesScript("12695");

    expect(script).toContain("panel_child_item_");
    expect(script).toContain("确认，下一步");
    expect(script).toContain("/spmp/commoditiesInfo");
    expect(script).toContain("const control = options.length ||");
    expect(script).not.toContain("soui-select-multiple");
    expect(script).not.toContain("ratio-list");
    expect(script).not.toContain("ratioTotal");
  });

  test("reports the CLI error reason and a recovery hint when the CLI fails", async () => {
    const runner = createZiniaoCommandRunner({
      command: await stubCli([
        `echo '{"ok": false, "error": {"type": "auth", "message": "API Key 绑定确认失败：绑定后未获取到服务端 Key"}}' >&2`,
        "exit 3",
      ]),
    });

    await expect(runner.run(["store", "list"])).rejects.toThrow(
      /type=auth[\s\S]*退出码=3[\s\S]*API Key 绑定确认失败：绑定后未获取到服务端 Key[\s\S]*ziniao-cli zclaw login/,
    );
  });

  test("names the IP whitelist as the recovery step when the platform rejects the address", async () => {
    const runner = createZiniaoCommandRunner({
      command: await stubCli([
        `echo '{"ok": false, "error": {"type": "gateway", "message": "gateway error [40004]: 业务处理失败 (sub: 400 - 应用禁止当前ip[120.34.152.131]访问)"}}' >&2`,
        "exit 1",
      ]),
    });

    await expect(runner.run(["store", "list"])).rejects.toThrow(
      /120\.34\.152\.131[\s\S]*open\.ziniao\.com/,
    );
  });

  test("keeps the raw output when the CLI does not print structured JSON", async () => {
    const runner = createZiniaoCommandRunner({
      command: await stubCli(["echo 'segmentation fault' >&2", "exit 139"]),
    });

    await expect(runner.run(["store", "list"])).rejects.toThrow(
      /退出码=139[\s\S]*segmentation fault[\s\S]*doctor/,
    );
  });

  test("shows what the CLI printed when stdout is not structured JSON", async () => {
    const runner = createZiniaoCommandRunner({
      command: await stubCli(["echo '✓ 店铺已打开'"]),
    });

    await expect(runner.run(["store", "open"])).rejects.toThrow(
      /ziniao-cli store open[\s\S]*店铺已打开/,
    );
  });

  test("accepts a command that succeeds without printing structured JSON", async () => {
    const runner = createZiniaoCommandRunner({
      command: await stubCli(["echo '✓ 店铺已关闭' >&2", "exit 0"]),
    });

    await expect(runner.run(["store", "close", "--id", "zn-1"])).resolves.toBeUndefined();
  });

  test("normalizes live SHEIN women-shoes controls into stable rule metadata", async () => {
    const run = vi.fn()
      .mockRejectedValueOnce(new Error("No running store window"))
      .mockResolvedValueOnce({ ok: true, data: { reused: false } })
      .mockResolvedValueOnce(pageResult({
        url: "https://www.geiwohuo.com/#/oversea-home", bodyText: "GS10001",
      }))
      .mockResolvedValueOnce({ ok: true, data: { navigated: true } })
      .mockResolvedValueOnce(pageResult({
        url: "https://sellerhub.shein.com/#/spmc/commodities-category/followsales-pro/list", bodyText: "GS10001",
      }))
      .mockResolvedValueOnce(pageResult({
        ok: true,
        title: { mode: "legacy", language: "en", maxLength: 150 },
        categories: [{
          id: "women-shoes",
          label: "鞋子>女士鞋子>女士平底单鞋",
          path: [{ label: "鞋子" }, { label: "女士鞋子" }, { id: "women-shoes", label: "女士平底单鞋" }],
        }],
        fields: [{
          id: "material",
          label: "鞋面材质",
          labelEn: "Upper Material",
          control: "select",
          required: true,
          requirement: "required",
          options: ["pu", "leather"],
          optionLabels: { pu: "PU", leather: "真皮" },
        }, {
          id: "occasion",
          label: "场合",
          labelEn: "Occasion",
          control: "select",
          required: false,
          requirement: "recommended",
        }],
        // 发布页只有选定主规格值后才渲染“其他规格”行，DOM 扫描只能读到主规格。
        variantAxes: [],
        variantAxisLimit: 3,
        media: { minimumWidth: 1000, minimumHeight: 1000, maximumCount: 9 },
      }))
      // 规格轴以平台属性模板接口为准，一次就能拿到颜色和尺寸。
      .mockResolvedValueOnce(pageResult({
        ok: true,
        fields: [],
        variantAxes: [{
          id: "27", label: "颜色", labelEn: "Color", role: "main",
          requirement: "recommended", supportsImages: true,
          options: [{ id: "112", label: "黑色", labelEn: "Black" }],
        }, {
          id: "87", label: "尺寸", labelEn: "Size", role: "other",
          requirement: "recommended", supportsImages: false,
          options: [{
            id: "5718105", label: "210", labelEn: "210",
            groupId: "323", groupLabel: "国际码",
          }],
        }],
      }));
    const adapter = createZiniaoStoreAdapter({ run }, { loginWaitMs: 0 });

    await expect(adapter.readRules!({
      storeId: "store-1",
      platformStoreId: "GS10001",
      profileDirectory: "/unused",
      visible: false,
      externalStoreId: "zn-1",
      externalStoreName: "紫鸟女鞋一店",
      categoryId: "women-shoes",
    })).resolves.toEqual({
      parserVersion: "shein-women-shoes-ziniao-6",
      title: { mode: "legacy", language: "en", maxLength: 150 },
      categories: [{
        id: "women-shoes",
        label: "鞋子>女士鞋子>女士平底单鞋",
        path: [{ label: "鞋子" }, { label: "女士鞋子" }, { id: "women-shoes", label: "女士平底单鞋" }],
      }],
      fields: [{
        id: "material",
        label: "鞋面材质",
        labelEn: "Upper Material",
        control: "select",
        required: true,
        requirement: "required",
        options: ["pu", "leather"],
        optionLabels: { pu: "PU", leather: "真皮" },
      }, {
        id: "occasion",
        label: "场合",
        labelEn: "Occasion",
        control: "select",
        required: false,
        requirement: "recommended",
      }],
      variantAxes: [{
        id: "27", label: "颜色", labelEn: "Color", role: "main",
        requirement: "recommended", supportsImages: true,
        options: [{ id: "112", label: "黑色", labelEn: "Black" }],
      }, {
        id: "87", label: "尺寸", labelEn: "Size", role: "other",
        requirement: "recommended", supportsImages: false,
        options: [{
          id: "5718105", label: "210", labelEn: "210",
          groupId: "323", groupLabel: "国际码",
        }],
      }],
      variantAxisLimit: 3,
      media: { minimumWidth: 1000, minimumHeight: 1000, maximumCount: 9 },
    });
    expect(run.mock.calls[3]?.[0]).toEqual([
      "page", "visit", "--store-id", "zn-1",
      "--url", "https://sellerhub.shein.com/#/spmc/commodities-category/followsales-pro/list?externalSystem=spmp",
      "--wait-until", "domcontentloaded", "--timeout", "30000",
      "--target-id", "target-1",
    ]);
  });

  test("reads rules from an already open matching SHEIN publication page without taking ownership", async () => {
    const run = vi.fn()
      .mockResolvedValueOnce(pageResult({
        url: "https://sellerhub.shein.com/#/spmp/commoditiesInfo?mode=add",
        bodyText: "卖家中心 GS10001 已选分类 鞋子>女士鞋子>女士乐福鞋 修改分类",
      }))
      .mockResolvedValueOnce(pageResult({
        ok: true,
        title: { mode: "legacy", language: "en", maxLength: 150 },
        categories: [{ id: "12695", label: "鞋子>女士鞋子>女士乐福鞋" }],
        fields: [{
          id: "material",
          label: "鞋面材质",
          control: "select",
          required: true,
          requirement: "required",
        }],
        variantAxes: [],
      }))
      .mockResolvedValueOnce(pageResult({
        ok: true,
        fields: [],
        variantAxes: [{ id: "27", label: "颜色", labelEn: "Color", role: "main", options: [] }],
      }));
    const adapter = createZiniaoStoreAdapter({ run }, { loginWaitMs: 0 });

    await expect(adapter.readRules!({
      storeId: "store-1",
      platformStoreId: "GS10001",
      profileDirectory: "/unused",
      visible: false,
      externalStoreId: "zn-1",
      externalStoreName: "紫鸟女鞋一店",
      categoryId: "12695",
    })).resolves.toMatchObject({
      categories: [{ id: "12695", label: "鞋子>女士鞋子>女士乐福鞋" }],
      fields: [{ id: "material", label: "鞋面材质", required: true }],
      parserVersion: "shein-women-shoes-ziniao-6",
      variantAxes: [{ id: "27", label: "颜色", role: "main" }],
    });

    expect(run).toHaveBeenCalledTimes(3);
    expect(run.mock.calls.some((call) => call[0]?.[0] === "store")).toBe(false);
    expect(String(run.mock.calls[1]?.[0]?.[5])).toContain("const navigateToPublishing = false");
    expect(String(run.mock.calls[2]?.[0]?.[5])).toContain("query_attribute_templates");
  });

  test("rejects rule output outside the supported SHEIN women-shoes scope", async () => {
    const run = vi.fn()
      .mockRejectedValueOnce(new Error("No running store window"))
      .mockResolvedValueOnce({ ok: true, data: { reused: false } })
      .mockResolvedValueOnce(pageResult({
        url: "https://www.geiwohuo.com/#/oversea-home", bodyText: "GS10001",
      }))
      .mockResolvedValueOnce({ ok: true, data: { navigated: true } })
      .mockResolvedValueOnce(pageResult({
        url: "https://sellerhub.shein.com/#/spmc/commodities-category/followsales-pro/list", bodyText: "GS10001",
      }))
      .mockResolvedValueOnce(pageResult({
        ok: true,
        categories: [{ id: "mens-shirts", label: "男士衬衫" }],
        fields: [{ id: "title", label: "标题", control: "text", required: true }],
      }));
    const adapter = createZiniaoStoreAdapter({ run }, { loginWaitMs: 0 });

    await expect(adapter.readRules!({
      storeId: "store-1",
      platformStoreId: "GS10001",
      profileDirectory: "/unused",
      visible: false,
      externalStoreId: "zn-1",
      categoryId: "mens-shirts",
    })).rejects.toMatchObject({ code: "unsupported_publication_scope" });
  });

  test("generates a parseable category selection script that can ask for a page refresh", () => {
    const script = readRulesScript("12695", true);
    expect(() => new Function(script)).not.toThrow();
    expect(script).toContain("retryAfterRefresh");
    expect(readRulesScript("12695", false)).toContain("const navigateToPublishing = false");
  });

  test("maps the SHEIN attribute template API into fields and variant axes", async () => {
    const script = readAttributeTemplatesScript("8734", "鞋子>女士鞋子>女士时尚靴子>女士中筒靴");
    expect(() => new Function(`return ${script};`)).not.toThrow();
    const fetchMock = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({ code: "0", info: { data: [{ attribute_infos: [
        {
          attribute_id: 112, attribute_name: "鞋面材质", attribute_name_en: "Upper Material",
          attribute_status: 3, attribute_type: 4, attribute_mode: 3, attribute_doc: "如实填写",
          attribute_value_info_list: [
            { attribute_value_id: 1, attribute_value: "PU", attribute_value_en: "PU" },
            { attribute_value_id: 2, attribute_value: "真皮", attribute_value_en: "Leather" },
          ],
        },
        {
          attribute_id: 1002319, attribute_name: "系列", attribute_status: 2,
          attribute_type: 4, attribute_mode: 0, attribute_value_info_list: [],
        },
        {
          attribute_id: 159, attribute_name: "鞋内长 (cm)", attribute_status: 2,
          attribute_type: 2, attribute_mode: 0, attribute_value_info_list: [],
        },
        {
          attribute_id: 87, attribute_name: "尺寸", attribute_name_en: "Size",
          attribute_status: 2, attribute_type: 1, attribute_mode: 2,
          attribute_value_info_list: [
            {
              attribute_value_id: 1343, attribute_value: "EUR28",
              attribute_value_group_list: [{ id: 327, name: "欧洲码单码" }],
            },
          ],
        },
        {
          attribute_id: 27, attribute_name: "颜色", attribute_name_en: "Color",
          attribute_status: 2, attribute_type: 1, attribute_mode: 2,
          attribute_value_info_list: [{ attribute_value_id: 78, attribute_value: "杏色", attribute_value_en: "Apricot" }],
        },
      ] }] } }),
    }));
    const runScript = new Function("fetch", `return (${script});`) as (fake: unknown) => Promise<string>;

    const payload = JSON.parse(await runScript(fetchMock));

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(payload.categories).toEqual([{
      id: "8734",
      label: "鞋子>女士鞋子>女士时尚靴子>女士中筒靴",
      path: [{ id: "8734", label: "鞋子>女士鞋子>女士时尚靴子>女士中筒靴" }],
    }]);
    expect(payload.fields).toEqual([
      {
        id: "112", label: "鞋面材质", labelEn: "Upper Material", control: "select",
        required: true, requirement: "required",
        options: ["1", "2"], optionLabels: { 1: "PU", 2: "真皮 / Leather" },
      },
      { id: "1002319", label: "系列", control: "text", required: false, requirement: "optional" },
      { id: "159", label: "鞋内长 (cm)", control: "number", required: false, requirement: "optional" },
    ]);
    // 颜色是主销售属性，尺寸排在其后。
    expect(payload.variantAxes).toEqual([
      {
        id: "27", label: "颜色", labelEn: "Color", requirement: "optional", role: "main",
        supportsImages: true,
        options: [{ id: "78", label: "杏色", labelEn: "Apricot" }],
      },
      {
        id: "87", label: "尺寸", labelEn: "Size", requirement: "optional", role: "other",
        supportsImages: false,
        options: [{ id: "1343", label: "EUR28", groupId: "327", groupLabel: "欧洲码单码" }],
      },
    ]);
  });

  test("reads a catalog field scheme from the template API without touching the category picker", async () => {
    const run = vi.fn(async (args: string[]) => {
      void args;
      return pageResult({
        url: "https://sellerhub.shein.com/#/spmp/commoditiesInfo?mode=add",
        bodyText: "GS10001",
      });
    });
    run.mockResolvedValueOnce(pageResult({
      url: "https://sellerhub.shein.com/#/spmp/commoditiesInfo?mode=add",
      bodyText: "GS10001",
    }));
    run.mockResolvedValueOnce(pageResult({
      ok: true,
      title: { mode: "structured", language: "en" },
      categories: [{ id: "8734", label: "鞋子>女士鞋子>女士时尚靴子>女士中筒靴" }],
      fields: [{ id: "112", label: "鞋面材质", control: "select", required: true, requirement: "required" }],
      variantAxes: [],
    }));
    const adapter = createZiniaoStoreAdapter({ run }, { loginWaitMs: 0 });

    await expect(adapter.readRules!({
      storeId: "store-1",
      platformStoreId: "GS10001",
      profileDirectory: "/unused",
      visible: false,
      externalStoreId: "zn-1",
      categoryId: "8734",
      categoryLabel: "鞋子>女士鞋子>女士时尚靴子>女士中筒靴",
      scope: "catalog",
    })).resolves.toMatchObject({
      parserVersion: "shein-attribute-template-1",
      fields: [{ id: "112", label: "鞋面材质", required: true }],
    });
    expect(run.mock.calls.every((call) => call[0]?.[1] !== "visit")).toBe(true);
    expect(String(run.mock.calls.at(-1)?.[0]?.[5])).toContain("query_attribute_templates");
  });

  test("keeps an out-of-scope category readable when collecting category fields", async () => {
    const run = vi.fn()
      .mockRejectedValueOnce(new Error("No running store window"))
      .mockResolvedValueOnce({ ok: true, data: { reused: false } })
      .mockResolvedValueOnce(pageResult({
        url: "https://www.geiwohuo.com/#/oversea-home", bodyText: "GS10001",
      }))
      .mockResolvedValueOnce({ ok: true, data: { navigated: true } })
      .mockResolvedValueOnce(pageResult({
        url: "https://sellerhub.shein.com/#/spmc/commodities-category/followsales-pro/list", bodyText: "GS10001",
      }))
      .mockResolvedValueOnce(pageResult({
        ok: true,
        categories: [{ id: "mens-shirts", label: "男士衬衫" }],
        fields: [{ id: "title", label: "标题", control: "text", required: true }],
      }));
    const adapter = createZiniaoStoreAdapter({ run }, { loginWaitMs: 0 });

    await expect(adapter.readRules!({
      storeId: "store-1",
      platformStoreId: "GS10001",
      profileDirectory: "/unused",
      visible: false,
      externalStoreId: "zn-1",
      categoryId: "mens-shirts",
      scope: "catalog",
    })).resolves.toMatchObject({
      categories: [{ id: "mens-shirts", label: "男士衬衫" }],
      fields: [{ id: "title", label: "标题", control: "text", required: true }],
    });
  });

  test("refreshes the publishing page once when the category panel did not render children", async () => {
    const run = vi.fn()
      .mockRejectedValueOnce(new Error("No running store window"))
      .mockResolvedValueOnce({ ok: true, data: { reused: false } })
      .mockResolvedValueOnce(pageResult({
        url: "https://www.geiwohuo.com/#/oversea-home", bodyText: "GS10001",
      }))
      .mockResolvedValueOnce({ ok: true, data: { navigated: true } })
      .mockResolvedValueOnce(pageResult({
        url: "https://sellerhub.shein.com/#/spmc/commodities-category/followsales-pro/list", bodyText: "GS10001",
      }))
      .mockResolvedValueOnce(pageResult({ ok: false, retryAfterRefresh: true, categories: [], fields: [] }))
      .mockResolvedValueOnce({ ok: true, data: { navigated: true } })
      .mockResolvedValueOnce(pageResult({
        url: "https://sellerhub.shein.com/#/spmc/commodities-category/followsales-pro/list", bodyText: "GS10001",
      }))
      .mockResolvedValueOnce(pageResult({
        ok: true,
        categories: [{ id: "12695", label: "鞋子>女士鞋子>女士乐福鞋" }],
        fields: [{ id: "material", label: "鞋面材质", control: "select", required: true }],
      }));
    const adapter = createZiniaoStoreAdapter({ run }, { loginWaitMs: 0 });

    await expect(adapter.readRules!({
      storeId: "store-1",
      platformStoreId: "GS10001",
      profileDirectory: "/unused",
      visible: false,
      externalStoreId: "zn-1",
      externalStoreName: "紫鸟女鞋一店",
      categoryId: "12695",
    })).resolves.toMatchObject({
      categories: [{ id: "12695", label: "鞋子>女士鞋子>女士乐福鞋" }],
      fields: [{ id: "material", label: "鞋面材质", required: true }],
    });
    const visits = run.mock.calls.filter((call) => call[0]?.[0] === "page" && call[0]?.[1] === "visit");
    expect(visits).toHaveLength(2);
    const rulesCalls = run.mock.calls.filter((call) =>
      String(call[0]?.[5]).includes("const navigateToPublishing"));
    expect(String(rulesCalls.at(-1)?.[0]?.[5])).toContain("const navigateToPublishing = true");
  });

  test("lists bindable stores from the official CLI response", async () => {
    const runner: ZiniaoCommandRunner = {
      run: vi.fn(async () => ({ ok: true, data: [
        { store_id: "zn-1", store_name: "紫鸟女鞋一店" },
        { id: "zn-2", name: "紫鸟女鞋二店" },
      ] })),
    };
    const adapter = createZiniaoStoreAdapter(runner, { loginWaitMs: 0 });

    await expect(adapter.listExternalStores!()).resolves.toEqual([
      { externalStoreId: "zn-1", name: "紫鸟女鞋一店" },
      { externalStoreId: "zn-2", name: "紫鸟女鞋二店" },
    ]);
    expect(runner.run).toHaveBeenCalledWith(["store", "list"]);
  });

  test("opens login visibly and releases the window after the expected SHEIN store is connected", async () => {
    const run = vi.fn()
      .mockResolvedValueOnce({ ok: true, data: { reused: false } })
      .mockResolvedValueOnce({ ok: true, data: { result: JSON.stringify({
        url: "https://www.geiwohuo.com/#/oversea-home",
        bodyText: "GS10001",
      }), targetId: "target-1" } })
      .mockResolvedValueOnce({ ok: true, data: { closed: true } });
    const adapter = createZiniaoStoreAdapter({ run }, { loginWaitMs: 0 });

    await expect(adapter.connect({
      storeId: "store-1",
      platformStoreId: "GS10001",
      profileDirectory: "/unused",
      visible: true,
      externalStoreId: "zn-1",
      externalStoreName: "紫鸟女鞋一店",
    })).resolves.toBe("connected");

    expect(run.mock.calls[0]?.[0]).toEqual([
      "store", "open", "--id", "zn-1", "--expected-name", "紫鸟女鞋一店",
      "--url", "https://sso.geiwohuo.com/#/login",
    ]);
    expect(run.mock.calls[2]?.[0]).toEqual(["store", "close", "--id", "zn-1"]);
  });

  test("re-navigates the store when the page fails to load for the store proxy", async () => {
    const run = vi.fn()
      .mockResolvedValueOnce({ ok: true, data: { reused: false } })
      .mockResolvedValueOnce(pageResult({
        url: "chrome-error://chromewebdata/",
        bodyText: "This site can’t be reached ERR_SOCKS_CONNECTION_FAILED",
      }))
      .mockResolvedValueOnce({ ok: true, data: { navigated: true } })
      .mockResolvedValueOnce(pageResult({
        url: "https://www.geiwohuo.com/#/oversea-home",
        bodyText: "卖家中心 GS10001",
      }))
      .mockResolvedValueOnce({ ok: true, data: { closed: true } });
    const adapter = createZiniaoStoreAdapter({ run }, {
      loginWaitMs: 1_000, pollIntervalMs: 0, navigationRetryIntervalMs: 0,
    });

    await expect(adapter.connect(connectInput)).resolves.toBe("connected");

    expect(run.mock.calls[2]?.[0]).toEqual([
      "page", "visit", "--store-id", "zn-1",
      "--url", "https://sso.geiwohuo.com/#/login", "--wait-until", "domcontentloaded",
      "--target-id", "target-1",
    ]);
    expect(run.mock.calls[4]?.[0]).toEqual(["store", "close", "--id", "zn-1"]);
  });

  test("reports an unavailable store proxy when the page keeps failing", async () => {
    const failing = pageResult({
      url: "chrome-error://chromewebdata/",
      bodyText: "This site can’t be reached ERR_SOCKS_CONNECTION_FAILED",
    });
    const run = vi.fn()
      .mockResolvedValueOnce({ ok: true, data: { reused: false } })
      .mockResolvedValue(failing);
    const adapter = createZiniaoStoreAdapter({ run }, {
      loginWaitMs: 1_000, pollIntervalMs: 0, navigationRetryIntervalMs: 0,
      navigationRetryAttempts: 3,
    });

    await expect(adapter.connect(connectInput)).rejects.toThrow(/代理暂时不可用[\s\S]*3 次/);
  });

  test("borrows a Ziniao window the user already opened and keeps it open", async () => {
    const run = vi.fn()
      .mockResolvedValueOnce({ ok: true, data: { reused: true } })
      .mockResolvedValueOnce(pageResult({
        url: "https://www.geiwohuo.com/#/oversea-home", bodyText: "GS10001",
      }))
      .mockResolvedValue({ ok: true, data: { result: JSON.stringify(true) } });
    const adapter = createZiniaoStoreAdapter({ run }, { loginWaitMs: 0 });

    await expect(adapter.openPublishingPage({
      storeId: "store-1",
      platformStoreId: "GS10001",
      profileDirectory: "/unused",
      visible: false,
      externalStoreId: "zn-1",
      externalStoreName: "紫鸟女鞋一店",
      title: "Women boots",
    })).resolves.toEqual({
      verified: true,
    });
    expect(run.mock.calls.some((call) => call[0]?.[0] === "store" && call[0]?.[1] === "close"))
      .toBe(false);
    await adapter.closeAll!();
    expect(run.mock.calls.some((call) => call[0]?.[0] === "store" && call[0]?.[1] === "close"))
      .toBe(false);
  });

  test("returns an upload challenge and retries only that upload after confirmation", async () => {
    const run = vi.fn()
      .mockResolvedValueOnce({ ok: true, data: { reused: false } })
      .mockResolvedValueOnce(pageResult({
        url: "https://www.geiwohuo.com/#/oversea-home", bodyText: "GS10001",
      }))
      // 店铺窗口停在首页时，填表前会先按来源确认不是编辑器页，再显式访问发布页。
      .mockResolvedValueOnce(pageResult({ url: "https://www.geiwohuo.com/#/oversea-home" }))
      .mockResolvedValueOnce({ ok: true, data: { navigated: true } })
      .mockResolvedValueOnce(pageResult({
        url: "https://sellerhub.shein.com/#/spmp/commoditiesInfo?id=1", bodyText: "GS10001 已选分类",
      }))
      .mockResolvedValueOnce(pageResult({ ok: true, hasAttributeForm: true }))
      .mockResolvedValueOnce(pageResult({ needsSwitch: false }))
      .mockResolvedValueOnce(pageResult({ found: false }))
      .mockResolvedValueOnce(pageResult({ verified: true, mismatches: [] }))
      .mockResolvedValueOnce(pageResult({ found: false }))
      .mockResolvedValueOnce({ ok: true, data: {
        confirmationRequired: true,
        confirmationToken: "secret-token",
        confirmationMessage: "确认上传 /data/shoe.jpg",
        screenshotFilePath: "/tmp/upload-confirmation.png",
      } })
      .mockResolvedValueOnce({ ok: true, data: {
        confirmationRequired: false, attached: true, stage: "input_consumed",
      } });
    const adapter = createZiniaoStoreAdapter({ run }, { loginWaitMs: 0 });
    const input = {
      storeId: "store-1",
      platformStoreId: "GS10001",
      profileDirectory: "/unused",
      visible: false,
      externalStoreId: "zn-1",
      externalStoreName: "紫鸟女鞋一店",
      attemptId: "attempt-1",
      categoryId: "women-shoes",
      submissionMode: "automatic" as const,
      content: {
        title: { value: "Women boots" },
        description: { value: "Pointed toe boots" },
        dynamicFields: { brand: { value: "no-brand" } },
        defaults: { warehouse: "US" },
        skus: [{ enabled: true, storeSku: "BOOT-1", inventory: 100, price: { amount: "29.99" } }],
        media: [{ assetRef: "/data/shoe.jpg" }],
      },
    };

    const result = await adapter.fillAndVerify!(input);
    expect(result).toMatchObject({
      verified: false,
      state: "authorization_required",
      challenge: {
        kind: "local_file_upload",
        message: "确认上传 /data/shoe.jpg",
        screenshotFilePath: "/tmp/upload-confirmation.png",
      },
    });
    if (result.state !== "authorization_required") throw new Error("Expected authorization challenge");
    const challengeId = result.challenge.challengeId;
    await expect(adapter.confirmAuthorization!({
      ...input,
      challengeId,
    })).resolves.toMatchObject({ state: "verified", verified: true });
    expect(run.mock.calls.find((call) => (call[0] || []).includes("--confirmation-token"))?.[0]).toEqual([
      "page", "upload", "--store-id", "zn-1", "--purpose", "image",
      "--hint", "商品图片", "--file", "/data/shoe.jpg",
      "--confirmation-token", "secret-token",
      "--target-id", "target-1",
    ]);
  });

  test("uploads each selected same-color image in the saved draft order", async () => {
    const run = vi.fn()
      .mockResolvedValueOnce({ ok: true, data: { reused: false } })
      .mockResolvedValueOnce(pageResult({
        url: "https://www.geiwohuo.com/#/oversea-home", bodyText: "GS10001",
      }))
      // 店铺窗口停在首页时，填表前会先按来源确认不是编辑器页，再显式访问发布页。
      .mockResolvedValueOnce(pageResult({ url: "https://www.geiwohuo.com/#/oversea-home" }))
      .mockResolvedValueOnce({ ok: true, data: { navigated: true } })
      .mockResolvedValueOnce(pageResult({
        url: "https://sellerhub.shein.com/#/spmp/commoditiesInfo?id=1", bodyText: "GS10001 已选分类",
      }))
      .mockResolvedValueOnce(pageResult({ ok: true, hasAttributeForm: true }))
      .mockResolvedValueOnce(pageResult({ needsSwitch: false }))
      .mockResolvedValueOnce(pageResult({ found: false }))
      .mockResolvedValueOnce(pageResult({ verified: true, mismatches: [], attachedMedia: [] }))
      .mockResolvedValueOnce(pageResult({ found: false }))
      .mockResolvedValueOnce({ ok: true, data: { confirmationRequired: false, attached: true, stage: "input_consumed" } })
      .mockResolvedValueOnce({ ok: true, data: { confirmationRequired: false, attached: true, stage: "input_consumed" } });
    const adapter = createZiniaoStoreAdapter({ run }, { loginWaitMs: 0 });

    await expect(adapter.fillAndVerify!({
      storeId: "store-1",
      platformStoreId: "GS10001",
      profileDirectory: "/unused",
      visible: false,
      externalStoreId: "zn-1",
      externalStoreName: "紫鸟女鞋一店",
      attemptId: "attempt-skc-media",
      categoryId: "women-shoes",
      submissionMode: "manual",
      content: {
        title: { value: "Women loafers" },
        variantAxes: [{
          axisCode: "color",
          sourceName: "颜色",
          values: [
            { valueId: "black", sourceLabel: "黑色" },
            { valueId: "brown", sourceLabel: "棕色" },
          ],
        }],
        media: [
          { assetRef: "/data/black-main.jpg", sourceRole: "main", colorValueId: "black" },
          { assetRef: "/data/black-sku.jpg", sourceRole: "sku", colorValueId: "black" },
          { assetRef: "/data/brown-sku.jpg", sourceRole: "sku", colorValueId: "brown" },
        ],
      },
    })).resolves.toMatchObject({ state: "verified", verified: true });

    const uploads = run.mock.calls
      .map((call) => call[0])
      .filter((args) => args?.[0] === "page" && args[1] === "upload");
    expect(uploads).toEqual([
      [
        "page", "upload", "--store-id", "zn-1", "--purpose", "image",
        "--hint", "黑色 主规格图 细节图",
        "--file", "/data/black-main.jpg", "--file", "/data/black-sku.jpg",
        "--target-id", "target-1",
      ],
      [
        "page", "upload", "--store-id", "zn-1", "--purpose", "image",
        "--hint", "棕色 主规格图 细节图", "--file", "/data/brown-sku.jpg",
        "--target-id", "target-1",
      ],
    ]);
  });

  test("waits for the store number instead of calling a loading page another store", async () => {
    const run = vi.fn()
      .mockResolvedValueOnce({ ok: true, data: { reused: false } })
      // 窗口刚打开，卖家后台还没把店铺号渲染出来。
      .mockResolvedValueOnce(pageResult({
        url: "https://www.geiwohuo.com/#/oversea-home", bodyText: "",
      }))
      .mockResolvedValueOnce(pageResult({
        url: "https://www.geiwohuo.com/#/oversea-home", bodyText: "GS10001",
      }))
      // 店铺窗口停在首页时，填表前会先按来源确认不是编辑器页，再显式访问发布页。
      .mockResolvedValueOnce(pageResult({ url: "https://www.geiwohuo.com/#/oversea-home" }))
      .mockResolvedValueOnce({ ok: true, data: { navigated: true } })
      .mockResolvedValueOnce(pageResult({
        url: "https://sellerhub.shein.com/#/spmp/commoditiesInfo?id=1", bodyText: "GS10001 已选分类",
      }))
      .mockResolvedValueOnce(pageResult({ ok: true, hasAttributeForm: true }))
      .mockResolvedValueOnce(pageResult({ needsSwitch: false }))
      .mockResolvedValueOnce(pageResult({ found: false }))
      .mockResolvedValueOnce(pageResult({ verified: true, mismatches: [] }));
    const adapter = createZiniaoStoreAdapter({ run }, { loginWaitMs: 0, pollIntervalMs: 0 });

    await expect(adapter.fillAndVerify!({
      storeId: "store-1",
      platformStoreId: "GS10001",
      profileDirectory: "/unused",
      visible: true,
      externalStoreId: "zn-1",
      attemptId: "attempt-1",
      categoryId: "women-shoes",
      submissionMode: "manual",
      content: { title: { value: "Women boots" } },
    })).resolves.not.toMatchObject({ state: "connection_required" });
    // 窗口停在卖家中心首页时只点「商品发布」会得到空白主体，必须显式访问发布页。
    expect(run.mock.calls.some((call) => call[0]?.[0] === "page" && call[0]?.[1] === "visit"
      && String(call[0]?.[5]).includes("commodities-category"))).toBe(true);
  });

  test("keeps an already open editor page without navigating again", async () => {
    const run = vi.fn()
      .mockResolvedValueOnce({ ok: true, data: { reused: true } })
      .mockResolvedValueOnce(pageResult({
        url: "https://sellerhub.shein.com/#/spmp/commoditiesInfo?id=1",
        bodyText: "GS10001 已选分类 女士单鞋",
      }))
      .mockResolvedValueOnce(pageResult({
        url: "https://sellerhub.shein.com/#/spmp/commoditiesInfo?id=1",
        bodyText: "GS10001 已选分类 女士单鞋",
      }))
      .mockResolvedValueOnce(pageResult({ ok: true, hasAttributeForm: true }))
      .mockResolvedValueOnce(pageResult({ needsSwitch: false }))
      .mockResolvedValueOnce(pageResult({ found: false }))
      .mockResolvedValueOnce(pageResult({ verified: true, mismatches: [] }));
    const adapter = createZiniaoStoreAdapter({ run }, { loginWaitMs: 0, pollIntervalMs: 0 });

    await adapter.fillAndVerify!({
      storeId: "store-1",
      platformStoreId: "GS10001",
      profileDirectory: "/unused",
      visible: true,
      externalStoreId: "zn-1",
      attemptId: "attempt-1",
      categoryId: "women-shoes",
      submissionMode: "manual",
      content: { title: { value: "Women boots" } },
    });

    expect(run.mock.calls.some((call) => call[0]?.[1] === "visit")).toBe(false);
  });

  test("still reports another store when a different store number is visible", async () => {
    const run = vi.fn()
      .mockResolvedValueOnce({ ok: true, data: { reused: false } })
      .mockResolvedValueOnce(pageResult({
        url: "https://www.geiwohuo.com/#/oversea-home", bodyText: "GS20002",
      }));
    const adapter = createZiniaoStoreAdapter({ run }, { loginWaitMs: 0, identityWaitMs: 0 });

    await expect(adapter.fillAndVerify!({
      storeId: "store-1",
      platformStoreId: "GS10001",
      profileDirectory: "/unused",
      visible: true,
      externalStoreId: "zn-1",
      attemptId: "attempt-1",
      categoryId: "women-shoes",
      submissionMode: "manual",
      content: { title: { value: "Women boots" } },
    })).resolves.toEqual({
      state: "connection_required",
      verified: false,
      reason: "The open SHEIN session belongs to a different store.",
    });
  });

  test("returns field-level differences when SHEIN does not retain filled values", async () => {
    const run = vi.fn()
      .mockResolvedValueOnce({ ok: true, data: { reused: false } })
      .mockResolvedValueOnce(pageResult({
        url: "https://www.geiwohuo.com/#/oversea-home", bodyText: "GS10001",
      }))
      // 店铺窗口停在首页时，填表前会先按来源确认不是编辑器页，再显式访问发布页。
      .mockResolvedValueOnce(pageResult({ url: "https://www.geiwohuo.com/#/oversea-home" }))
      .mockResolvedValueOnce({ ok: true, data: { navigated: true } })
      .mockResolvedValueOnce(pageResult({
        url: "https://sellerhub.shein.com/#/spmp/commoditiesInfo?id=1", bodyText: "GS10001 已选分类",
      }))
      .mockResolvedValueOnce(pageResult({ ok: true, hasAttributeForm: true }))
      .mockResolvedValueOnce(pageResult({ needsSwitch: false }))
      .mockResolvedValueOnce(pageResult({ found: false }))
      .mockResolvedValueOnce(pageResult({
        verified: false,
        mismatches: ["title", "field:material", "price:BOOT-1"],
      }))
      .mockResolvedValueOnce(pageResult({ found: false }));
    const adapter = createZiniaoStoreAdapter({ run }, { loginWaitMs: 0 });

    await expect(adapter.fillAndVerify!({
      storeId: "store-1",
      platformStoreId: "GS10001",
      profileDirectory: "/unused",
      visible: true,
      externalStoreId: "zn-1",
      attemptId: "attempt-1",
      categoryId: "women-shoes",
      submissionMode: "manual",
      content: { title: { value: "Women boots" } },
    })).resolves.toEqual({
      state: "mismatch",
      verified: false,
      mismatches: ["title", "field:material", "price:BOOT-1"],
    });
  });

  test("reports the failing step instead of field differences when the editor never opens", async () => {
    const run = vi.fn()
      .mockResolvedValueOnce({ ok: true, data: { reused: false } })
      .mockResolvedValueOnce(pageResult({
        url: "https://www.geiwohuo.com/#/oversea-home", bodyText: "GS10001",
      }))
      .mockResolvedValueOnce(pageResult({ url: "https://www.geiwohuo.com/#/oversea-home" }))
      .mockResolvedValueOnce({ ok: true, data: { navigated: true } })
      .mockResolvedValueOnce(pageResult({
        url: "https://sellerhub.shein.com/#/spmp/commoditiesInfo?id=1", bodyText: "GS10001 已选分类",
      }))
      .mockResolvedValueOnce(pageResult({ ok: false, reason: "category-not-selected" }));
    const adapter = createZiniaoStoreAdapter({ run }, { loginWaitMs: 0 });

    await expect(adapter.fillAndVerify!({
      storeId: "store-1",
      platformStoreId: "GS10001",
      profileDirectory: "/unused",
      visible: true,
      externalStoreId: "zn-1",
      attemptId: "attempt-1",
      categoryId: "women-shoes",
      submissionMode: "manual",
      content: { title: { value: "Women boots" } },
    })).resolves.toEqual({
      state: "mismatch",
      verified: false,
      mismatches: ["category-editor:category-not-selected"],
    });
  });

  test("fills the SHEIN product code with the uploaded product code", async () => {
    const run = vi.fn()
      .mockResolvedValueOnce({ ok: true, data: { reused: false } })
      .mockResolvedValueOnce(pageResult({
        url: "https://www.geiwohuo.com/#/oversea-home", bodyText: "GS10001",
      }))
      .mockResolvedValueOnce(pageResult({ url: "https://www.geiwohuo.com/#/oversea-home" }))
      .mockResolvedValueOnce({ ok: true, data: { navigated: true } })
      .mockResolvedValueOnce(pageResult({
        url: "https://sellerhub.shein.com/#/spmp/commoditiesInfo?id=1", bodyText: "GS10001 已选分类",
      }))
      .mockResolvedValueOnce(pageResult({ ok: true, hasAttributeForm: true }))
      .mockResolvedValueOnce(pageResult({ verified: true, mismatches: [] }));
    const adapter = createZiniaoStoreAdapter({ run }, { loginWaitMs: 0 });

    await adapter.fillAndVerify!({
      storeId: "store-1",
      platformStoreId: "GS10001",
      profileDirectory: "/unused",
      visible: true,
      externalStoreId: "zn-1",
      attemptId: "attempt-1",
      categoryId: "women-shoes",
      submissionMode: "manual",
      content: {
        title: { value: "Women boots" },
        productCode: { value: "1044263996932", source: "collected_product" },
      },
    });

    const fillCall = run.mock.calls.find((call) =>
      call[0]?.[0] === "page" && call[0]?.[1] === "exec" && String(call[0]?.[5]).includes("货号"));
    expect(String(fillCall?.[0]?.[5])).toContain("1044263996932");
    expect(String(fillCall?.[0]?.[5])).toContain("货号");
  });

  test("releases an app-owned visible session before continuing headlessly", async () => {
    const run = vi.fn()
      .mockResolvedValueOnce({ ok: true, data: { reused: false } })
      .mockResolvedValueOnce(pageResult({ url: "https://www.geiwohuo.com/#/oversea-home", bodyText: "GS10001" }))
      .mockResolvedValueOnce(pageResult({ url: "https://www.geiwohuo.com/#/oversea-home" }))
      .mockResolvedValueOnce({ ok: true, data: { navigated: true } })
      .mockResolvedValueOnce(pageResult({
        url: "https://sellerhub.shein.com/#/spmp/commoditiesInfo?id=1", bodyText: "GS10001 已选分类",
      }))
      .mockResolvedValueOnce(pageResult({ ok: true, hasAttributeForm: true }))
      .mockResolvedValueOnce(pageResult({ needsSwitch: false }))
      .mockResolvedValueOnce(pageResult({ found: false }))
      .mockResolvedValueOnce(pageResult({ verified: true, mismatches: [] }))
      .mockResolvedValueOnce(pageResult({ found: false }))
      .mockResolvedValueOnce({ ok: true, data: { attached: true } })
      .mockResolvedValueOnce({ ok: true, data: { closed: true } })
      .mockResolvedValueOnce({ ok: true, data: { reused: false } })
      .mockResolvedValueOnce(pageResult({ url: "https://www.geiwohuo.com/#/oversea-home", bodyText: "GS10001" }))
      .mockResolvedValueOnce(pageResult({ url: "https://www.geiwohuo.com/products", bodyText: "BOOT-1 已上架" }));
    const adapter = createZiniaoStoreAdapter({ run }, { loginWaitMs: 0 });
    const common = {
      storeId: "store-1", platformStoreId: "GS10001", profileDirectory: "/unused",
      externalStoreId: "zn-1", externalStoreName: "紫鸟女鞋一店",
    };
    await adapter.fillAndVerify!({
      ...common, visible: true, attemptId: "attempt-1", categoryId: "women-shoes",
      submissionMode: "manual", content: {
        title: { value: "Women boots" }, description: { value: "Pointed toe boots" },
        skus: [{ enabled: true, storeSku: "BOOT-1", inventory: 100, price: { amount: "29.99" } }],
        media: [{ assetRef: "/data/shoe.jpg" }],
      },
    });
    await adapter.syncStatus!({ ...common, visible: false, storeSkus: ["BOOT-1"], title: "Women boots" });
    expect(run.mock.calls.find((call) => call[0]?.[1] === "close")?.[0]).toEqual(["store", "close", "--id", "zn-1"]);
    expect(run.mock.calls.map((call) => (call[0] || []).join(" ")).some((line) => line.includes("--headless"))).toBe(true);
  });

  test("fixes each store's target page and never lets one store's target reach another", async () => {
    const { run, calls } = targetAwareRunner({
      "zn-1": { targetId: "target-A", platformStoreId: "GS10001" },
      "zn-2": { targetId: "target-B", platformStoreId: "GS10002" },
    });
    const adapter = createZiniaoStoreAdapter({ run }, { loginWaitMs: 0 });
    const readCatalog = (externalStoreId: string, platformStoreId: string) => adapter.readCategories!({
      storeId: `store-${externalStoreId}`,
      platformStoreId,
      profileDirectory: "/unused",
      visible: false,
      externalStoreId,
      externalStoreName: externalStoreId,
    });

    await Promise.all([readCatalog("zn-1", "GS10001"), readCatalog("zn-2", "GS10002")]);

    const pageCalls = calls.filter((args) => args[0] === "page");
    const targetOf = (args: string[]) => args[args.indexOf("--target-id") + 1];
    const storeOf = (args: string[]) => args[args.indexOf("--store-id") + 1];
    // 发现目标之后，同一店铺的页面命令必须固定带上自己的 target-id。
    expect(pageCalls.some((args) => storeOf(args) === "zn-1" && targetOf(args) === "target-A")).toBe(true);
    expect(pageCalls.some((args) => storeOf(args) === "zn-2" && targetOf(args) === "target-B")).toBe(true);
    expect(pageCalls.some((args) => storeOf(args) === "zn-1" && targetOf(args) === "target-B")).toBe(false);
    expect(pageCalls.some((args) => storeOf(args) === "zn-2" && targetOf(args) === "target-A")).toBe(false);
  });

  test("stops the store when target discovery does not return a target ID", async () => {
    const run = vi.fn()
      .mockResolvedValueOnce({ ok: true, data: { reused: false } })
      .mockResolvedValueOnce({
        ok: true,
        data: { result: JSON.stringify({
          url: "https://www.geiwohuo.com/#/oversea-home",
          bodyText: "GS10001",
        }) },
      });
    const adapter = createZiniaoStoreAdapter({ run }, { loginWaitMs: 0 });

    await expect(adapter.openPublishingPage!({
      storeId: "store-1",
      platformStoreId: "GS10001",
      profileDirectory: "/unused",
      visible: true,
      externalStoreId: "zn-1",
      externalStoreName: "紫鸟女鞋一店",
      title: "Women boots",
    })).rejects.toMatchObject({ code: "store_identity_mismatch" });
    expect(run).toHaveBeenCalledTimes(2);
  });

  test("navigates the bound target before invalidating it", async () => {
    const { run, calls } = targetAwareRunner({
      "zn-1": { targetId: "target-A", platformStoreId: "GS10001" },
    });
    const adapter = createZiniaoStoreAdapter({ run }, { loginWaitMs: 0 });

    await adapter.readCategories!({
      storeId: "store-1",
      platformStoreId: "GS10001",
      profileDirectory: "/unused",
      visible: false,
      externalStoreId: "zn-1",
      externalStoreName: "紫鸟女鞋一店",
    });

    const visit = calls.find((args) => args[0] === "page" && args[1] === "visit");
    expect(visit).toEqual(expect.arrayContaining(["--store-id", "zn-1", "--target-id", "target-A"]));
  });

  test.each([
    { account: "GS10001", challenge: false, observedStore: "GS10001", clicked: true, state: "verified" },
    { account: "GS10001", challenge: true, observedStore: "GS10001", clicked: false, state: "connection_required" },
    { account: "GS20002", challenge: false, observedStore: "GS10001", clicked: false, state: "connection_required" },
    { account: "GS10001", challenge: false, observedStore: "GS20002", clicked: true, state: "connection_required" },
  ])("checks SellerHub login before binding the editor ($account, $challenge, $observedStore)", async ({
    account, challenge, observedStore, clicked, state,
  }) => {
    const editor = targetAwareRunner({ "zn-1": { targetId: "target-1", platformStoreId: observedStore } });
    const location = new URL("https://sellerhub.shein.com/#/login/account");
    const body = { innerText: challenge ? "账号登录 安全验证" : "账号登录 忘记密码" };
    const visible = { offsetWidth: 1 };
    const submit = { ...visible, disabled: false, getAttribute: () => null };
    const document = {
      body,
      documentElement: { dataset: {} },
      querySelectorAll: (selector: string) => selector === "input"
        ? [{ ...visible, type: "text", value: account }, { ...visible, type: "password", value: "" }]
        : [submit],
    };
    let submitted = false;
    const run = vi.fn(async (args: string[]) => {
      const script = args[args.indexOf("--script") + 1] ?? "";
      if (script === browserTargetIdentityScript() && !submitted) {
        return pageResult({ url: location.href, bodyText: body.innerText });
      }
      if (script.includes("commerceAssistantAutoLoginAttempted")) {
        const result = new Function("location", "document", `return ${script}`)(location, document) as string;
        return { ok: true, data: { result, targetId: "target-1" } };
      }
      if (args[0] === "page" && args[1] === "click") {
        submitted = true;
        return { ok: true, data: { clicked: true, targetId: "target-1" } };
      }
      return editor.run(args);
    });
    const adapter = createZiniaoStoreAdapter({ run }, { identityWaitMs: 0 });

    await expect(adapter.runPublicationStep!({
      ...packageEditorInput, step: "editor_binding", content: {},
    })).resolves.toMatchObject({ state });
    expect(run.mock.calls.filter(([args]) => args[0] === "page" && args[1] === "click"))
      .toHaveLength(clicked ? 1 : 0);
  });

  test("runs one named publication section and returns its bound execution identity", async () => {
    const { run, calls } = targetAwareRunner({
      "zn-1": { targetId: "target-A", platformStoreId: "GS10001" },
    });
    const adapter = createZiniaoStoreAdapter({ run }, { loginWaitMs: 0 });
    const common = {
      storeId: "store-1",
      platformStoreId: "GS10001",
      profileDirectory: "/unused",
      visible: false,
      externalStoreId: "zn-1",
      externalStoreName: "紫鸟女鞋一店",
      attemptId: "attempt-1",
      categoryId: "women-shoes",
      submissionMode: "manual" as const,
      revisionId: "revision-1",
      productCode: "PRODUCT-1",
      content: {
        title: { value: "Women boots" },
        description: { value: "Pointed toe boots" },
        productCode: { value: "PRODUCT-1" },
      },
    };

    await expect(adapter.runPublicationStep!({ ...common, step: "editor_binding" }))
      .resolves.toMatchObject({ state: "verified", identity: {
        storeId: "store-1",
        attemptId: "attempt-1",
        step: "editor_binding",
        externalStoreId: "zn-1",
        platformStoreId: "GS10001",
        targetId: "target-A",
        revisionId: "revision-1",
        productCode: "PRODUCT-1",
      } });
    await expect(adapter.runPublicationStep!({ ...common, step: "basic_information" }))
      .resolves.toMatchObject({ state: "verified", identity: { step: "basic_information" } });

    expect(calls.filter((args) => args[0] === "page" && args[1] === "exec" &&
      String(args[args.indexOf("--script") + 1]).includes("hasAttributeForm"))).toHaveLength(0);
    const secondStepCalls = calls.slice(calls.findLastIndex((args) => args[0] === "store" && args[1] === "open"));
    expect(secondStepCalls.some((args) => args[0] === "page" && args[1] === "upload")).toBe(false);
    expect(secondStepCalls.every((args) => args[0] !== "page" || args.includes("--target-id") || (
      args[1] === "exec" && String(args[args.indexOf("--script") + 1]).includes("bodyText: document.body")
    ))).toBe(true);
  });

  test("accepts SHEIN-normalized custom colors and clears a stale variant popup before the next value", async () => {
    const { run } = targetAwareRunner(
      { "zn-1": { targetId: "target-A", platformStoreId: "GS10001" } },
      {
        variantValues: [],
        customVariantLabels: { "实色黑色": "实色黑" },
        blockedVariantControlAfter: 1,
      },
    );
    const adapter = createZiniaoStoreAdapter({ run }, { loginWaitMs: 0 });
    const common = {
      storeId: "store-1", platformStoreId: "GS10001", profileDirectory: "/unused",
      visible: false, externalStoreId: "zn-1", externalStoreName: "紫鸟女鞋一店",
      attemptId: "attempt-colors", categoryId: "women-shoes", submissionMode: "manual" as const,
      revisionId: "revision-colors", productCode: "953298591160",
    };

    await expect(adapter.runPublicationStep!({ ...common, step: "editor_binding", content: {} }))
      .resolves.toMatchObject({ state: "verified" });
    await expect(adapter.runPublicationStep!({
      ...common,
      step: "variants",
      content: {
        variantAxes: [{
          platformAttributeLabel: "颜色",
          values: [
            {
              sourceLabel: "实色黑色", platformValueLabel: "实色黑色",
              platformValueId: "", platformValueSource: "custom",
            },
            { sourceLabel: "红色", platformValueLabel: "红色", platformValueId: "544" },
          ],
        }],
      },
    })).resolves.toMatchObject({ state: "verified", verified: true });
  });

  test("opens a fresh editor when a finished target is reused for a newer revision", async () => {
    const { run, calls } = targetAwareRunner({
      "zn-1": { targetId: "target-A", platformStoreId: "GS10001" },
    });
    const adapter = createZiniaoStoreAdapter({ run }, { loginWaitMs: 0 });
    const step = (revisionId: string) => adapter.runPublicationStep!({
      storeId: "store-1", platformStoreId: "GS10001", profileDirectory: "/unused",
      visible: false, externalStoreId: "zn-1", externalStoreName: "紫鸟女鞋一店",
      attemptId: `attempt-${revisionId}`, step: "editor_binding", categoryId: "women-shoes",
      submissionMode: "manual", revisionId, productCode: "PRODUCT-1", content: {},
    });

    await expect(step("revision-1")).resolves.toMatchObject({ state: "verified" });
    await expect(step("revision-2")).resolves.toMatchObject({
      state: "verified",
      identity: { targetId: "target-A", revisionId: "revision-2" },
    });
    expect(calls.filter((args) => args[0] === "page" && args[1] === "visit")).toHaveLength(2);

    await expect(adapter.runPublicationStep!({
      storeId: "store-1", platformStoreId: "GS10001", profileDirectory: "/unused",
      visible: false, externalStoreId: "zn-1", externalStoreName: "紫鸟女鞋一店",
      attemptId: "attempt-revision-1", step: "basic_information", categoryId: "women-shoes",
      submissionMode: "manual", revisionId: "revision-1", productCode: "PRODUCT-1", content: {},
    })).resolves.toMatchObject({
      state: "identity_mismatch",
      expectedIdentity: { targetId: "target-A", revisionId: "revision-1" },
      observedIdentity: { targetId: "target-A", revisionId: "revision-2" },
    });
  });

  test("returns the browser binding with the verified form result", async () => {
    const { run } = targetAwareRunner({
      "zn-1": { targetId: "target-A", platformStoreId: "GS10001" },
    });
    const adapter = createZiniaoStoreAdapter({ run }, { loginWaitMs: 0 });

    const result = await adapter.fillAndVerify!({
      storeId: "store-1", platformStoreId: "GS10001", profileDirectory: "/unused",
      visible: false, externalStoreId: "zn-1", externalStoreName: "紫鸟女鞋一店",
      attemptId: "attempt-1", categoryId: "women-shoes", submissionMode: "manual",
      revisionId: "revision-9", productCode: "1063103311845",
      content: {
        title: { value: "Women boots" },
        media: [{ assetRef: "/data/shoe.jpg" }],
        skus: [{ enabled: true, storeSku: "BOOT-1", inventory: 100, price: { amount: "29.99" } }],
      },
    });

    expect(result).toMatchObject({
      state: "verified",
      verified: true,
      binding: {
        externalStoreId: "zn-1",
        platformStoreId: "GS10001",
        targetId: "target-A",
        revisionId: "revision-9",
        productCode: "1063103311845",
      },
    });
  });

  test("recovers a headless store once when a trusted click is not interactable", async () => {
    const { run, calls } = targetAwareRunner(
      { "zn-1": { targetId: "target-A", platformStoreId: "GS10001" } },
      { clickFailures: 3 },
    );
    const adapter = createZiniaoStoreAdapter({ run }, { loginWaitMs: 0, pollIntervalMs: 0 });

    const result = await adapter.fillAndVerify!({
      storeId: "store-1", platformStoreId: "GS10001", profileDirectory: "/unused",
      visible: false, externalStoreId: "zn-1", externalStoreName: "紫鸟女鞋一店",
      attemptId: "attempt-click", categoryId: "women-shoes", submissionMode: "manual",
      content: {
        title: { value: "Women boots" },
        dynamicFields: { material: { value: "112" } },
        media: [{ assetRef: "/data/shoe.jpg" }],
      },
    });

    // 三次点击失败后只重开这一家应用持有的店铺，并改成可见窗口再点一次。
    expect(calls.filter((args) => args[1] === "close")).toEqual([["store", "close", "--id", "zn-1"]]);
    expect(calls.some((args) =>
      args[0] === "store" && args[1] === "open" && !args.includes("--headless"))).toBe(true);
    expect(calls.filter((args) => args[0] === "page" && args[1] === "click")).toHaveLength(4);
    expect(result).toMatchObject({ verified: true });
  });

  test("stops a store when the fixed target page is reused for another revision", async () => {
    const { run } = targetAwareRunner({
      "zn-1": { targetId: "target-A", platformStoreId: "GS10001" },
    });
    const adapter = createZiniaoStoreAdapter({ run }, { loginWaitMs: 0 });
    const fill = (revisionId: string) => adapter.fillAndVerify!({
      storeId: "store-1", platformStoreId: "GS10001", profileDirectory: "/unused",
      visible: false, externalStoreId: "zn-1", externalStoreName: "紫鸟女鞋一店",
      attemptId: `attempt-${revisionId}`, categoryId: "women-shoes", submissionMode: "manual",
      revisionId,
      content: {
        title: { value: "Women boots" },
        media: [{ assetRef: "/data/shoe.jpg" }],
        skus: [{ enabled: true, storeSku: "BOOT-1", inventory: 100, price: { amount: "29.99" } }],
      },
    });

    await expect(fill("revision-1")).resolves.toMatchObject({ state: "verified" });
    // 同一个固定目标页面只服务一个修订：换成另一个修订必须停下来，而不是覆盖填写。
    await expect(fill("revision-2")).resolves.toEqual({
      state: "identity_mismatch",
      verified: false,
      reason: "The fixed browser target target-A is bound to revision revision-1.",
    });
  });

  test("rediscovers one matching target and replays a target-not-found command once", async () => {
    const { run, calls } = targetAwareRunner(
      { "zn-1": { targetId: "target-A", platformStoreId: "GS10001" } },
      { targetNotFoundAfterEditorBinding: true, replacementTargetId: "target-B" },
    );
    const adapter = createZiniaoStoreAdapter({ run }, { loginWaitMs: 0 });
    const common = {
      storeId: "store-1", platformStoreId: "GS10001", profileDirectory: "/unused",
      visible: false, externalStoreId: "zn-1", externalStoreName: "紫鸟女鞋一店",
      attemptId: "attempt-1", categoryId: "women-shoes", submissionMode: "manual" as const,
      revisionId: "revision-1", productCode: "PRODUCT-1", content: {
        title: { value: "Women boots" }, productCode: { value: "PRODUCT-1" },
      },
    };

    await expect(adapter.runPublicationStep!({ ...common, step: "editor_binding" }))
      .resolves.toMatchObject({ state: "verified", identity: { targetId: "target-A" } });
    await expect(adapter.runPublicationStep!({ ...common, step: "basic_information" }))
      .resolves.toMatchObject({ state: "verified", identity: { targetId: "target-B" } });

    const targetlessDiscoveries = calls.filter((args) =>
      args[0] === "page" && args[1] === "exec" &&
      String(args[args.indexOf("--script") + 1]).includes("bodyText: document.body") &&
      !args.includes("--target-id"));
    expect(targetlessDiscoveries).toHaveLength(3);
    const replayedIdentityReads = calls.filter((args) => {
      const script = String(args[args.indexOf("--script") + 1] ?? "");
      return args.includes("--target-id") && args.includes("target-B") &&
        script.includes("commerceAssistantRevisionId") &&
        !script.includes("bodyText: document.body") &&
        !script.includes("dataset.commerceAssistantRevisionId =");
    });
    expect(replayedIdentityReads).toHaveLength(1);
    expect(calls.some((args) => args[0] === "page" && ["list", "tabs"].includes(args[1] ?? ""))).toBe(false);
  });

  test("rediscovers the page target after ZClaw reports a stale-target CDP error", async () => {
    const { run } = targetAwareRunner(
      { "zn-1": { targetId: "target-A", platformStoreId: "GS10001" } },
      {
        targetCdpErrorAfterEditorBinding: true,
        replacementTargetId: "target-B",
      },
    );
    const adapter = createZiniaoStoreAdapter({ run }, { loginWaitMs: 0 });
    const common = {
      storeId: "store-1", platformStoreId: "GS10001", profileDirectory: "/unused",
      visible: false, externalStoreId: "zn-1", externalStoreName: "紫鸟女鞋一店",
      attemptId: "attempt-cdp-recovery", categoryId: "women-shoes", submissionMode: "manual" as const,
      revisionId: "revision-1", productCode: "PRODUCT-1", content: {
        title: { value: "Women boots" }, productCode: { value: "PRODUCT-1" },
      },
    };

    await expect(adapter.runPublicationStep!({ ...common, step: "editor_binding" }))
      .resolves.toMatchObject({ state: "verified", identity: { targetId: "target-A" } });
    await expect(adapter.runPublicationStep!({ ...common, step: "basic_information" }))
      .resolves.toMatchObject({ state: "verified", identity: { targetId: "target-B" } });
  });

  test("does not replay a target-not-found command when the replacement identity differs", async () => {
    const { run, calls } = targetAwareRunner(
      { "zn-1": { targetId: "target-A", platformStoreId: "GS10001" } },
      {
        targetNotFoundAfterEditorBinding: true,
        replacementTargetId: "target-B",
        recoveredRevisionId: "other-revision",
      },
    );
    const adapter = createZiniaoStoreAdapter({ run }, { loginWaitMs: 0 });
    const common = {
      storeId: "store-1", platformStoreId: "GS10001", profileDirectory: "/unused",
      visible: false, externalStoreId: "zn-1", externalStoreName: "紫鸟女鞋一店",
      attemptId: "attempt-1", categoryId: "women-shoes", submissionMode: "manual" as const,
      revisionId: "revision-1", productCode: "PRODUCT-1", content: {
        title: { value: "Women boots" }, productCode: { value: "PRODUCT-1" },
      },
    };

    await expect(adapter.runPublicationStep!({ ...common, step: "editor_binding" }))
      .resolves.toMatchObject({ state: "verified" });
    await expect(adapter.runPublicationStep!({ ...common, step: "basic_information" }))
      .rejects.toMatchObject({
        code: "store_identity_mismatch",
        details: {
          expectedIdentity: { targetId: "target-B", revisionId: "revision-1", productCode: "PRODUCT-1" },
          observedIdentity: { targetId: "target-B", revisionId: "other-revision", productCode: "PRODUCT-1" },
        },
      });
    expect(calls.filter((args) => args.includes("--target-id") && args.includes("target-B"))).toHaveLength(0);
  });

  test("rejects automatic submission when the fixed editor identity changed", async () => {
    const { run, calls } = targetAwareRunner({
      "zn-1": { targetId: "target-A", platformStoreId: "GS10001" },
    });
    const adapter = createZiniaoStoreAdapter({ run }, { loginWaitMs: 0 });
    await adapter.runPublicationStep!({
      storeId: "store-1", platformStoreId: "GS10001", profileDirectory: "/unused",
      visible: false, externalStoreId: "zn-1", externalStoreName: "紫鸟女鞋一店",
      attemptId: "attempt-1", step: "editor_binding", categoryId: "women-shoes",
      submissionMode: "automatic", revisionId: "revision-1", productCode: "PRODUCT-1", content: {},
    });

    await expect(adapter.submit!({
      storeId: "store-1", platformStoreId: "GS10001", profileDirectory: "/unused",
      visible: false, externalStoreId: "zn-1", externalStoreName: "紫鸟女鞋一店",
      attemptId: "attempt-1", revisionId: "revision-2", productCode: "PRODUCT-1",
    })).rejects.toMatchObject({
      code: "store_identity_mismatch",
      details: {
        expectedIdentity: { step: "automatic_submission", targetId: "target-A", revisionId: "revision-2" },
        observedIdentity: { targetId: "target-A", revisionId: "revision-1" },
      },
    });
    expect(calls.some((args) => args[0] === "page" && args[1] === "click")).toBe(false);
  });

  test("advances one media file per call and resumes from the page instead of process memory", async () => {
    const mediaSlots = [[0, 0, 1, 1, 1]];
    const { run, calls } = targetAwareRunner(
      { "zn-1": { targetId: "target-A", platformStoreId: "GS10001" } },
      { mediaSlots, mediaColors: ["米白色"] },
    );
    const editorInput = {
      storeId: "store-1", platformStoreId: "GS10001", profileDirectory: "/unused",
      visible: false, externalStoreId: "zn-1", externalStoreName: "紫鸟女鞋一店",
      attemptId: "attempt-media", categoryId: "women-shoes", submissionMode: "automatic" as const,
      revisionId: "revision-1", productCode: "PRODUCT-1",
    };
    const content = {
      variantAxes: [{ axisCode: "color", values: [{ valueId: "color-1", sourceLabel: "米白色" }] }],
      media: [
        { assetRef: "/data/a.jpg", colorValueId: "color-1", sourceRole: "sku" },
        { assetRef: "/data/b.jpg", colorValueId: "color-1", sourceRole: "detail" },
        { assetRef: "/data/c.jpg", colorValueId: "color-1", sourceRole: "detail" },
      ],
    };
    const uploads = () => calls.filter((args) => args[0] === "page" && args[1] === "upload");

    const adapter = createZiniaoStoreAdapter({ run }, { loginWaitMs: 0, maxFilesPerStep: 1 });
    await adapter.runPublicationStep!({ ...editorInput, step: "editor_binding", content: {} });
    const first = await adapter.runPublicationStep!({ ...editorInput, step: "media_upload", content });

    // 限制 maxFilesPerStep=1 时一个周期只推进一步：上传、裁剪、回读之后交回调度重排。
    expect(first).toMatchObject({ state: "progressed", verified: false });
    // 进度单元带稳定身份：颜色、槽位、已落位张数，以及这次真正上传的本地文件。
    expect(first).toMatchObject({ reason: "media:progressed:color-1:detail:2/3:b.jpg" });
    expect(uploads()).toHaveLength(1);
    expect(uploads()[0]!.filter((arg) => arg === "--file")).toHaveLength(1);
    expect(mediaSlots[0]).toEqual([0, 0, 2, 1, 1]);

    // 新进程只知道页面槽位：已经落位的 2 张不再重传，只继续剩下的 1 张。
    const resumed = createZiniaoStoreAdapter({ run }, { loginWaitMs: 0, maxFilesPerStep: 1 });
    const second = await resumed.runPublicationStep!({ ...editorInput, step: "media_upload", content });
    expect(second).toMatchObject({ state: "verified", verified: true });
    expect(uploads()).toHaveLength(2);
    expect(mediaSlots[0]).toEqual([0, 0, 3, 1, 1]);

    const third = await resumed.runPublicationStep!({ ...editorInput, step: "media_upload", content });
    expect(third).toMatchObject({ state: "verified", verified: true });
    expect(uploads()).toHaveLength(2);
  });

  test("uploads multiple files within one color group per media_upload step and yields at color boundaries", async () => {
    const mediaSlots = [[0, 0, 0, 1, 1], [0, 0, 0, 1, 1]];
    const { run, calls } = targetAwareRunner(
      { "zn-1": { targetId: "target-A", platformStoreId: "GS10001" } },
      { mediaSlots, mediaColors: ["米白色", "黑色"] },
    );
    const editorInput = {
      storeId: "store-1", platformStoreId: "GS10001", profileDirectory: "/unused",
      visible: false, externalStoreId: "zn-1", externalStoreName: "紫鸟女鞋一店",
      attemptId: "attempt-media-batch", categoryId: "women-shoes", submissionMode: "automatic" as const,
      revisionId: "revision-1", productCode: "PRODUCT-1",
    };
    const content = {
      variantAxes: [{
        axisCode: "color",
        values: [
          { valueId: "color-1", sourceLabel: "米白色" },
          { valueId: "color-2", sourceLabel: "黑色" },
        ],
      }],
      media: [
        { assetRef: "/data/a.jpg", colorValueId: "color-1", sourceRole: "sku" },
        { assetRef: "/data/b.jpg", colorValueId: "color-1", sourceRole: "detail" },
        { assetRef: "/data/c.jpg", colorValueId: "color-1", sourceRole: "detail" },
        { assetRef: "/data/d.jpg", colorValueId: "color-2", sourceRole: "sku" },
      ],
    };
    const uploads = () => calls.filter((args) => args[0] === "page" && args[1] === "upload");

    const adapter = createZiniaoStoreAdapter({ run }, { loginWaitMs: 0 });
    await adapter.runPublicationStep!({ ...editorInput, step: "editor_binding", content: {} });
    const first = await adapter.runPublicationStep!({ ...editorInput, step: "media_upload", content });

    // 默认 maxFilesPerStep=5：单个颜色组内 3 张在一次步骤内连续传完，跨颜色边界再让步。
    expect(first).toMatchObject({
      state: "progressed",
      verified: false,
      reason: "media:progressed:color-1:detail:3/3:c.jpg",
    });
    expect(uploads()).toHaveLength(3);
    expect(mediaSlots).toEqual([[0, 0, 3, 1, 1], [0, 0, 0, 1, 1]]);

    const second = await adapter.runPublicationStep!({ ...editorInput, step: "media_upload", content });
    expect(second).toMatchObject({ state: "verified", verified: true });
    expect(uploads()).toHaveLength(4);
    expect(mediaSlots).toEqual([[0, 0, 3, 1, 1], [0, 0, 1, 1, 1]]);
  });

  test("completes crop dialogs after confirming an upload authorization challenge from media_upload", async () => {
    const mediaSlots = [[0, 0, 0, 1, 1]];
    const { run: baseRun, calls } = targetAwareRunner(
      { "zn-1": { targetId: "target-A", platformStoreId: "GS10001" } },
      { mediaSlots, mediaColors: ["米白色"] },
    );
    let uploadCalls = 0;
    const run = vi.fn(async (args: string[]) => {
      if (args[0] === "page" && args[1] === "upload") {
        uploadCalls += 1;
        calls.push(args);
        if (uploadCalls === 1) {
          return {
            ok: true,
            data: {
              confirmationRequired: true,
              confirmationToken: "crop-token-1",
              confirmationMessage: "允许上传图片",
            },
          };
        }
        return { ok: true, data: { confirmationRequired: false, attached: true } };
      }
      return await baseRun(args);
    });
    const adapter = createZiniaoStoreAdapter({ run }, { loginWaitMs: 0 });
    const editorInput = {
      storeId: "store-1", platformStoreId: "GS10001", profileDirectory: "/unused",
      visible: false, externalStoreId: "zn-1", externalStoreName: "紫鸟女鞋一店",
      attemptId: "attempt-media-crop", categoryId: "women-shoes", submissionMode: "automatic" as const,
      revisionId: "revision-1", productCode: "PRODUCT-1",
    };
    await adapter.runPublicationStep!({ ...editorInput, step: "editor_binding", content: {} });
    const stepResult = await adapter.runPublicationStep!({
      ...editorInput,
      step: "media_upload",
      content: {
        variantAxes: [{ axisCode: "color", values: [{ valueId: "color-1", sourceLabel: "米白色" }] }],
        media: [{ assetRef: "/data/a.jpg", colorValueId: "color-1", sourceRole: "detail" }],
      },
    });
    expect(stepResult.state).toBe("authorization_required");
    if (stepResult.state !== "authorization_required" || !stepResult.challenge) {
      throw new Error("Expected authorization challenge");
    }
    calls.length = 0;
    await expect(adapter.confirmAuthorization!({
      ...editorInput,
      challengeId: stepResult.challenge.challengeId,
    })).resolves.toMatchObject({ state: "verified", verified: true });
    expect(calls.some((args) => args[0] === "page" && args[1] === "exec" && args.some((part) => part.includes("so-modal-panel")))).toBe(true);
  });

  test("uploads into the row whose colour identity matches the draft, not the row number", async () => {
    // 页面把两个颜色渲染成与草稿相反的顺序：按行号猜就会把图传到另一个颜色上。
    const mediaSlots = [[0, 0, 0, 1, 1], [0, 0, 0, 1, 1]];
    const { run, calls } = targetAwareRunner(
      { "zn-1": { targetId: "target-A", platformStoreId: "GS10001" } },
      { mediaSlots, mediaColors: ["黑色", "米白色"] },
    );
    const adapter = createZiniaoStoreAdapter({ run }, { loginWaitMs: 0 });
    const editorInput = {
      storeId: "store-1", platformStoreId: "GS10001", profileDirectory: "/unused",
      visible: false, externalStoreId: "zn-1", externalStoreName: "紫鸟女鞋一店",
      attemptId: "attempt-media-identity", categoryId: "women-shoes", submissionMode: "automatic" as const,
      revisionId: "revision-1", productCode: "PRODUCT-1",
    };
    const content = {
      variantAxes: [{ axisCode: "color", values: [
        { valueId: "color-1", sourceLabel: "米白色" },
        { valueId: "color-2", sourceLabel: "黑色" },
      ] }],
      media: [
        { assetRef: "/data/cream.jpg", colorValueId: "color-1", sourceRole: "sku" },
        { assetRef: "/data/black.jpg", colorValueId: "color-2", sourceRole: "sku" },
      ],
    };
    await adapter.runPublicationStep!({ ...editorInput, step: "editor_binding", content: {} });

    await adapter.runPublicationStep!({ ...editorInput, step: "media_upload", content });
    const selectors = calls
      .filter((args) => args[1] === "upload")
      .map((args) => String(args[args.indexOf("--selector") + 1] ?? ""));

    expect(selectors).toEqual([expect.stringContaining("tr:nth-child(2)")]);
    expect(mediaSlots[1]).toEqual([0, 0, 1, 1, 1]);
    expect(mediaSlots[0]).toEqual([0, 0, 0, 1, 1]);
  });

  test("reports the colour identity that the media table does not show unambiguously", async () => {
    const editorInput = {
      storeId: "store-1", platformStoreId: "GS10001", profileDirectory: "/unused",
      visible: false, externalStoreId: "zn-1", externalStoreName: "紫鸟女鞋一店",
      attemptId: "attempt-media-missing", categoryId: "women-shoes", submissionMode: "automatic" as const,
      revisionId: "revision-1", productCode: "PRODUCT-1",
    };
    const content = {
      variantAxes: [{ axisCode: "color", values: [{ valueId: "color-1", sourceLabel: "米白色" }] }],
      media: [{ assetRef: "/data/cream.jpg", colorValueId: "color-1", sourceRole: "sku" }],
    };

    const missing = targetAwareRunner(
      { "zn-1": { targetId: "target-A", platformStoreId: "GS10001" } },
      { mediaSlots: [[0, 0, 1, 1, 1]], mediaColors: ["黑色"] },
    );
    const missingAdapter = createZiniaoStoreAdapter({ run: missing.run }, { loginWaitMs: 0 });
    await missingAdapter.runPublicationStep!({ ...editorInput, step: "editor_binding", content: {} });
    await expect(missingAdapter.runPublicationStep!({ ...editorInput, step: "media_upload", content }))
      .resolves.toMatchObject({
        state: "mismatch",
        verified: false,
        mismatches: ["media:color-row-missing:米白色"],
      });

    const duplicated = targetAwareRunner(
      { "zn-1": { targetId: "target-A", platformStoreId: "GS10001" } },
      { mediaSlots: [[0, 0, 1, 1, 1], [0, 0, 1, 1, 1]], mediaColors: ["米白色", "米白色"] },
    );
    const duplicatedAdapter = createZiniaoStoreAdapter({ run: duplicated.run }, { loginWaitMs: 0 });
    await duplicatedAdapter.runPublicationStep!({ ...editorInput, step: "editor_binding", content: {} });
    await expect(duplicatedAdapter.runPublicationStep!({ ...editorInput, step: "media_upload", content }))
      .resolves.toMatchObject({
        state: "mismatch",
        verified: false,
        mismatches: ["media:color-row-duplicate:米白色"],
    });
  });

  test("matches a SHEIN-normalized media-row color before its SKC suffix", async () => {
    const { run } = targetAwareRunner(
      { "zn-1": { targetId: "target-A", platformStoreId: "GS10001" } },
      {
        mediaSlots: [[0, 0, 0, 0, 0]],
        mediaColors: ["实色黑\nSKC：\nsx260917160078316624743"],
      },
    );
    const adapter = createZiniaoStoreAdapter({ run }, { loginWaitMs: 0 });
    const input = {
      storeId: "store-1", platformStoreId: "GS10001", profileDirectory: "/unused",
      visible: false, externalStoreId: "zn-1", externalStoreName: "紫鸟女鞋一店",
      attemptId: "attempt-media-normalized-color", categoryId: "women-shoes", submissionMode: "automatic" as const,
      revisionId: "revision-1", productCode: "PRODUCT-1",
    };
    const content = {
      variantAxes: [{ axisCode: "color", values: [{ valueId: "color-1", sourceLabel: "实色黑色" }] }],
      media: [{ assetRef: "/data/black.jpg", colorValueId: "color-1", sourceRole: "sku" }],
    };
    await adapter.runPublicationStep!({ ...input, step: "editor_binding", content: {} });

    await expect(adapter.runPublicationStep!({ ...input, step: "media_upload", content }))
      .resolves.toMatchObject({ state: "verified", verified: true });
  });

  test("turns a hanging upload command into a retryable wait instead of waiting forever", async () => {
    // 适配器的硬时限必须比紫鸟 CLI 自己的超时更短，否则 CLI 会先失败，
    // 超时永远降级不成可重试的资源等待。
    expect(commandTimeoutDefaultMs).toBeLessThan(ziniaoCliTimeoutDefaultMs);
    const mediaSlots = [[0, 0, 1, 1, 1]];
    const { run } = targetAwareRunner(
      { "zn-1": { targetId: "target-A", platformStoreId: "GS10001" } },
      { mediaSlots, mediaColors: ["米白色"] },
    );
    const hanging = vi.fn(async (args: string[]) =>
      args[1] === "upload" ? await new Promise<never>(() => {}) : await run(args));
    const adapter = createZiniaoStoreAdapter(
      { run: hanging },
      { loginWaitMs: 0, commandTimeoutMs: 30 },
    );
    const editorInput = {
      storeId: "store-1", platformStoreId: "GS10001", profileDirectory: "/unused",
      visible: false, externalStoreId: "zn-1", externalStoreName: "紫鸟女鞋一店",
      attemptId: "attempt-media-timeout", categoryId: "women-shoes", submissionMode: "automatic" as const,
      revisionId: "revision-1", productCode: "PRODUCT-1",
    };
    const content = {
      variantAxes: [{ axisCode: "color", values: [{ valueId: "color-1", sourceLabel: "米白色" }] }],
      media: [
        { assetRef: "/data/a.jpg", colorValueId: "color-1", sourceRole: "sku" },
        { assetRef: "/data/b.jpg", colorValueId: "color-1", sourceRole: "detail" },
      ],
    };
    await adapter.runPublicationStep!({ ...editorInput, step: "editor_binding", content: {} });

    await expect(adapter.runPublicationStep!({ ...editorInput, step: "media_upload", content }))
      .resolves.toMatchObject({
        state: "resource_timeout",
        verified: false,
        reason: "media:timeout:color-1:detail:upload",
      });
  });

  test("reports a mismatch when the page keeps fewer images than the draft has", async () => {
    const { run } = targetAwareRunner(
      { "zn-1": { targetId: "target-A", platformStoreId: "GS10001" } },
      { mediaSlots: [[0, 0, 1, 1, 1]], mediaColors: ["米白色"], mediaSlotsFrozen: true },
    );
    const adapter = createZiniaoStoreAdapter({ run }, { loginWaitMs: 0 });

    const editorInput = {
      storeId: "store-1", platformStoreId: "GS10001", profileDirectory: "/unused",
      visible: false, externalStoreId: "zn-1", externalStoreName: "紫鸟女鞋一店",
      attemptId: "attempt-media-frozen", categoryId: "women-shoes", submissionMode: "automatic" as const,
      revisionId: "revision-1", productCode: "PRODUCT-1",
    };
    await adapter.runPublicationStep!({ ...editorInput, step: "editor_binding", content: {} });

    const result = await adapter.runPublicationStep!({
      ...editorInput,
      step: "media_upload",
      content: {
        variantAxes: [{ axisCode: "color", values: [{ valueId: "color-1", sourceLabel: "米白色" }] }],
        media: [
          { assetRef: "/data/a.jpg", colorValueId: "color-1", sourceRole: "sku" },
          { assetRef: "/data/b.jpg", colorValueId: "color-1", sourceRole: "detail" },
          { assetRef: "/data/c.jpg", colorValueId: "color-1", sourceRole: "detail" },
        ],
      },
    });

    expect(result).toMatchObject({ state: "mismatch", verified: false });
    expect(result).toMatchObject({ mismatches: ["media:count:color-1:detail:1/3"] });
  });

  test("fills the SHEIN packaging block once and reads every SKU row back", async () => {
    const packageRows = [
      { weight: "600", size: ["28", "18", "11"], unit: "cm" },
      { weight: "600", size: ["28", "18", "11"], unit: "cm" },
    ];
    const { run, calls } = targetAwareRunner(
      { "zn-1": { targetId: "target-A", platformStoreId: "GS10001" } },
      { packageRows },
    );
    const adapter = createZiniaoStoreAdapter({ run }, { loginWaitMs: 0 });

    const editorInput = {
      storeId: "store-1", platformStoreId: "GS10001", profileDirectory: "/unused",
      visible: false, externalStoreId: "zn-1", externalStoreName: "紫鸟女鞋一店",
      attemptId: "attempt-package", categoryId: "women-shoes", submissionMode: "automatic" as const,
      revisionId: "revision-1", productCode: "PRODUCT-1",
    };
    await adapter.runPublicationStep!({ ...editorInput, step: "editor_binding", content: {} });

    const result = await adapter.runPublicationStep!({
      ...editorInput,
      step: "sales_package_data",
      content: {
        skus: [
          { sourceSkuId: "s-1", enabled: true, storeSku: "SKU-1", price: { amount: "99" }, inventory: 0 },
          { sourceSkuId: "s-2", enabled: true, storeSku: "SKU-2", price: { amount: "99" }, inventory: 0 },
        ],
        package: { weightGrams: 600, dimensionsCm: { length: 28, width: 18, height: 11 } },
      },
    });

    expect(result).toMatchObject({ state: "verified", verified: true });
    const scripts = calls.map((args) => String(args[args.indexOf("--script") + 1] ?? ""));
    const batchValues = scripts.find((script) => script.includes("byPlaceholder"));
    expect(batchValues).toContain("600");
    expect(batchValues).toContain("28");
    const selectors = calls
      .filter((args) => args[1] === "click")
      .map((args) => String(args[args.indexOf("--selector") + 1] ?? ""));
    expect(selectors).toContain("[data-commerce-assistant-package-apply]");
    expect(selectors).toContain("[data-commerce-assistant-package-expand]");
  });

  test("turns a native ZClaw timeout into a retryable publication wait", async () => {
    const base = targetAwareRunner(
      { "zn-1": { targetId: "target-A", platformStoreId: "GS10001" } },
      { packageRows: [{ weight: "620", size: ["28", "18", "11"], unit: "cm" }] },
    );
    let injectTimeout = false;
    const run = vi.fn(async (args: string[]) => {
      const script = String(args[args.indexOf("--script") + 1] ?? "");
      if (injectTimeout && script.includes("byPlaceholder")) {
        throw new StoreRequestError(
          "ziniao_cli_failed",
          "ZClaw 工具调用失败 [TIMEOUT]: Browser operation timed out",
          409,
        );
      }
      return await base.run(args);
    });
    const adapter = createZiniaoStoreAdapter({ run }, { loginWaitMs: 0 });
    await adapter.runPublicationStep!({ ...packageEditorInput, step: "editor_binding", content: {} });
    injectTimeout = true;

    await expect(adapter.runPublicationStep!({
      ...packageEditorInput,
      step: "sales_package_data",
      content: packageSnapshotContent,
    })).resolves.toMatchObject({
      state: "resource_timeout",
      verified: false,
      reason: "publication-step:timeout:sales_package_data:zclaw",
    });
  });

  test("falls back to the system default packaging and says so when the snapshot has none", async () => {
    const packageRows = [
      { weight: "500", size: ["25", "15", "10"], unit: "cm" },
      { weight: "500", size: ["25", "15", "10"], unit: "cm" },
    ];
    const { run, calls } = targetAwareRunner(
      { "zn-1": { targetId: "target-A", platformStoreId: "GS10001" } },
      { packageRows },
    );
    const adapter = createZiniaoStoreAdapter({ run }, { loginWaitMs: 0 });

    await adapter.runPublicationStep!({ ...packageEditorInput, step: "editor_binding", content: {} });

    const result = await adapter.runPublicationStep!({
      ...packageEditorInput,
      step: "sales_package_data",
      content: {
        skus: [
          { sourceSkuId: "s-1", enabled: true, storeSku: "SKU-1", price: { amount: "99" }, inventory: 0 },
          { sourceSkuId: "s-2", enabled: true, storeSku: "SKU-2", price: { amount: "99" }, inventory: 0 },
        ],
      },
    });

    // 快照缺值不能让发布停在一个可自愈的缺项上：填系统默认件重尺，并把这件事报出来。
    expect(result).toMatchObject({
      state: "verified",
      verified: true,
      reason: "sales-package:system-default-package",
    });
    expect(calls.some((args) =>
      args.includes("[data-commerce-assistant-package-apply]"))).toBe(true);
    const batchValues = calls
      .map((args) => String(args[args.indexOf("--script") + 1] ?? ""))
      .find((script) => script.includes("byPlaceholder"));
    expect(batchValues).toContain("500");
    expect(batchValues).toContain("25");
  });

  test("accepts equivalent decimal formatting when every package row matches the snapshot", async () => {
    const { run } = targetAwareRunner(
      { "zn-1": { targetId: "target-A", platformStoreId: "GS10001" } },
      {
        packageRows: [
          { weight: "620.0", size: ["28.0", "18", "11.00"], unit: "cm" },
          { weight: "620", size: ["28", "18.0", "11"], unit: "cm" },
        ],
      },
    );
    const adapter = createZiniaoStoreAdapter({ run }, { loginWaitMs: 0 });
    await adapter.runPublicationStep!({ ...packageEditorInput, step: "editor_binding", content: {} });

    const result = await adapter.runPublicationStep!({
      ...packageEditorInput,
      step: "sales_package_data",
      content: packageSnapshotContent,
    });

    expect(result).toMatchObject({ state: "verified", verified: true });
  });

  test("reports the exact SKU row and side when a package value was not written", async () => {
    const { run } = targetAwareRunner(
      { "zn-1": { targetId: "target-A", platformStoreId: "GS10001" } },
      {
        packageRows: [
          { weight: "620", size: ["28", "18", "11"], unit: "cm" },
          // 第二行还是系统默认重量，宽度也没写上。
          { weight: "500", size: ["28", "", "11"], unit: "cm" },
        ],
      },
    );
    const adapter = createZiniaoStoreAdapter({ run }, { loginWaitMs: 0 });
    await adapter.runPublicationStep!({ ...packageEditorInput, step: "editor_binding", content: {} });

    const result = await adapter.runPublicationStep!({
      ...packageEditorInput,
      step: "sales_package_data",
      content: packageSnapshotContent,
    });

    expect(result).toMatchObject({ state: "mismatch", verified: false });
    expect(result).toMatchObject({
      mismatches: ["package:weight:2", "package:width:2"],
    });
  });

  test("reports a package row whose side was written in a unit other than cm", async () => {
    const { run } = targetAwareRunner(
      { "zn-1": { targetId: "target-A", platformStoreId: "GS10001" } },
      {
        packageRows: [
          { weight: "620", size: ["28", "18", "11"], unit: "cm" },
          { weight: "620", size: ["11.02", "7.09", "4.33"], unit: "inch" },
        ],
      },
    );
    const adapter = createZiniaoStoreAdapter({ run }, { loginWaitMs: 0 });
    await adapter.runPublicationStep!({ ...packageEditorInput, step: "editor_binding", content: {} });

    const result = await adapter.runPublicationStep!({
      ...packageEditorInput,
      step: "sales_package_data",
      content: packageSnapshotContent,
    });

    expect(result).toMatchObject({
      state: "mismatch",
      verified: false,
      mismatches: ["package:length:2", "package:width:2", "package:height:2", "package:unit:2"],
    });
  });

  test("no longer reports placeholder capability gaps for implemented steps", async () => {
    const { run } = targetAwareRunner({
      "zn-1": { targetId: "target-A", platformStoreId: "GS10001" },
    });
    const adapter = createZiniaoStoreAdapter({ run }, { loginWaitMs: 0 });
    const common = {
      storeId: "store-1", platformStoreId: "GS10001", profileDirectory: "/unused",
      visible: false, externalStoreId: "zn-1", externalStoreName: "紫鸟女鞋一店",
      attemptId: "attempt-1", categoryId: "women-shoes", submissionMode: "automatic" as const,
      revisionId: "revision-1", productCode: "PRODUCT-1",
    };
    await adapter.runPublicationStep!({ ...common, step: "editor_binding", content: {} });

    // 这些步骤已经接上真实页面交互，不再返回「尚未实现」的占位缺口。
    const placeholderGap = /trusted-selection-and-readback-required|trusted-inventory-and-package-verification-required|slot-order-and-crop-verification-required/;
    for (const [step, content] of [
      ["variants", { variantAxes: [{ axisCode: "color" }] }],
      ["sales_package_data", { skus: [{ enabled: true, storeSku: "BOOT-1" }] }],
      ["media_upload", {
        variantAxes: [{ axisCode: "color", values: [{ valueId: "color-1", sourceLabel: "米白色" }] }],
        media: [{ assetRef: "/data/shoe.jpg", colorValueId: "color-1", sourceRole: "sku" }],
      }],
    ] as const) {
      const result = await adapter.runPublicationStep!({ ...common, step, content });
      expect(JSON.stringify(result)).not.toMatch(placeholderGap);
    }
  });

  test.each([
    { kind: "keywords", replacementStore: "GS10001", secondFailure: false },
    { kind: "trending", replacementStore: "GS10001", secondFailure: false },
    { kind: "keywords", replacementStore: "GS99999", secondFailure: false },
    { kind: "keywords", replacementStore: "GS10001", secondFailure: true },
  ] as const)("handles a navigated CDP target during $kind market reads ($replacementStore, repeat=$secondFailure)", async ({
    kind, replacementStore, secondFailure,
  }) => {
    let activeTarget = "market-before";
    let readCount = 0;
    const runs: string[] = [];
    const error = new StoreRequestError(
      "ziniao_cli_failed",
      "紫鸟 CLI 调用失败（type=zclaw，退出码=5）：ZClaw 工具调用失败 [CDP_ERROR]: Inspected target navigated or closed.",
      409,
    );
    const run = vi.fn(async (args: string[]) => {
      expect(args[0]).toBe("page");
      const target = args.includes("--target-id") ? args[args.indexOf("--target-id") + 1] : undefined;
      const script = args[args.indexOf("--script") + 1];
      if (script === browserTargetIdentityScript()) {
        return pageEnvelope({
          url: "https://sso.geiwohuo.com/#/sbn/market-analysis",
          bodyText: activeTarget === "market-before" ? "GS10001" : replacementStore,
        }, activeTarget);
      }
      expect(target).toBe(activeTarget);
      if (args[1] === "visit") return pageEnvelope({ navigated: true }, activeTarget);
      runs.push(target ?? "");
      if (++readCount === 1 || secondFailure) {
        activeTarget = "market-after";
        throw error;
      }
      return pageEnvelope({
        ok: true,
        popularRows: [{ rank: 1, keyword: "women loafers" }],
        fastGrowingRows: [{ rank: 1, keyword: "ballet flats" }],
        items: [{ rank: 1, productId: "12345678", title: "Women loafers", mainImageUrl: "https://img.example.com/1.jpg" }],
      }, activeTarget);
    });
    const adapter = createZiniaoStoreAdapter({ run }, { identityWaitMs: 0, loginWaitMs: 0 });
    const input = { ...connectInput, visible: false };
    const result = kind === "keywords"
      ? adapter.fetchSheinMarketKeywords!(input)
      : adapter.fetchSheinTrendingProducts!(input);

    if (replacementStore !== "GS10001") {
      await expect(result).rejects.toMatchObject({ code: "store_connection_required" });
      expect(runs).toEqual(["market-before"]);
    } else if (secondFailure) {
      await expect(result).rejects.toMatchObject({
        code: "ziniao_cli_failed",
        message: expect.stringContaining("紫鸟市场分析页面再次切换或关闭"),
      });
      expect(runs).toEqual(["market-before", "market-after"]);
    } else {
      await expect(result).resolves.toMatchObject(kind === "keywords"
        ? { popular: [expect.objectContaining({ keyword: "women loafers" })] }
        : { items: [expect.objectContaining({ productId: "12345678" })] });
      expect(runs).toEqual(["market-before", "market-after"]);
    }
  });

  test("reports the market analysis login page without executing the market reading script", async () => {
    let onLoginPage = false;
    const run = vi.fn(async (args: string[]) => {
      if (args[1] === "visit") {
        onLoginPage = true;
        return pageEnvelope({ navigated: true }, "market");
      }
      if (args[args.indexOf("--script") + 1] === browserTargetIdentityScript()) {
        return pageEnvelope({
          url: onLoginPage ? "https://sso.geiwohuo.com/#/login/GMPSSO" : "https://sellerhub.shein.com/",
          bodyText: onLoginPage ? "账号登录 忘记密码" : "GS10001",
        }, "market");
      }
      expect(args[args.indexOf("--script") + 1]).toContain("commerceAssistantAutoLoginAttempted");
      return pageEnvelope({ ready: false }, "market");
    });
    const adapter = createZiniaoStoreAdapter({ run }, { loginWaitMs: 0 });
    await expect(adapter.fetchSheinMarketKeywords!(connectInput)).rejects.toMatchObject({
      code: "store_connection_required",
      message: "请在紫鸟的 SHEIN 市场分析页面完成登录，再刷新市场数据。",
    });
    expect(run.mock.calls.filter(([args]) => args[1] === "visit")).toHaveLength(1);
  });

  test("maps unexpected runner errors in market analysis reads to StoreRequestError instead of 500", async () => {
    const adapter = createZiniaoStoreAdapter({
      run: vi.fn(async () => {
        throw new Error("Ziniao command timed out while visiting market analysis.");
      }),
    }, { loginWaitMs: 0 });

    const input = {
      storeId: "store-1",
      platformStoreId: "GS10001",
      profileDirectory: "/unused",
      visible: false,
      externalStoreId: "zn-1",
      externalStoreName: "紫鸟女鞋一店",
    };

    await expect(adapter.fetchSheinTrendingProducts!(input)).rejects.toMatchObject({
      code: "market_analysis_unrecognized",
      status: 409,
      message: "Ziniao command timed out while visiting market analysis.",
    });
    await expect(adapter.fetchSheinMarketKeywords!(input)).rejects.toMatchObject({
      code: "market_analysis_unrecognized",
      status: 409,
      message: "Ziniao command timed out while visiting market analysis.",
    });
  });
});

/**
 * 一个按脚本内容回答的紫鸟 runner：每个店铺的页面读取都会回报自己的 targetId，
 * 用来验证目标绑定会一路带下去，并且不会串到另一家店铺。
 */
function releasedSkc(
  sort: number,
  skcName: string,
  price: string,
  stockInfoList: Array<{ merchant_warehouse_code: string; inventory_num: number }>,
) {
  return {
    sort,
    skc_name: skcName,
    sku_list: [{
      mall_state: sort === 1 ? 0 : 1,
      sale_attribute_list: [
        { attribute_value_id: 100 + sort },
        { attribute_value_id: 32 },
      ],
      cost_info: { cost_price: price },
      weight: "420",
      length: "30",
      width: "18",
      height: "11",
      length_unit: "cm",
      stock_info_list: stockInfoList,
    }, {
      mall_state: 1,
      sale_attribute_list: [
        { attribute_value_id: 100 + sort },
        { attribute_value_id: 36 },
      ],
      cost_info: { cost_price: price },
      weight: "460",
      length: "31",
      width: "19",
      height: "12",
      length_unit: "cm",
      stock_info_list: [],
    }],
  };
}

function cn46Color(color: string, skc: string) {
  return {
    color,
    skc,
    price: "18.20",
    package: {
      weightGrams: 420,
      dimensionsCm: { length: 30, width: 18, height: 11 },
      unit: "cm" as const,
    },
    warehouse: { name: "西仓", inventory: 1 as const },
  };
}

function maintenanceSource(plan: {
  spu: string;
  itemCode: string;
  colors: ReadonlyArray<{
    color: string;
    skc: string;
    price: string;
    package: {
      weightGrams: number;
      dimensionsCm: { length: number; width: number; height: number };
      unit: "cm";
    };
    warehouse: { name: string };
  }>;
}) {
  return {
    ok: true,
    spu: plan.spu,
    itemCode: plan.itemCode,
    productStatus: "online",
    sizes: ["CN32"],
    colors: plan.colors.map((color) => ({
      color: color.color,
      skc: color.skc,
      status: "online",
      cn32: {
        price: color.price,
        package: color.package,
        warehouses: [{ name: color.warehouse.name, inventory: 5 }],
      },
    })),
  };
}

function maintenanceVerification(
  plan: Parameters<typeof maintenanceSource>[0],
  productStatus: "online" | "reviewing" = "online",
) {
  return {
    productStatus,
    observed: plan.colors.map((color) => ({
      color: color.color,
      skc: color.skc,
      price: color.price,
      package: [
        color.package.weightGrams,
        color.package.dimensionsCm.length,
        color.package.dimensionsCm.width,
        color.package.dimensionsCm.height,
      ],
      warehouse: { name: color.warehouse.name, inventory: "1" },
    })),
  };
}

function cn46EditFlowResult(
  script: string,
  plan: Parameters<typeof maintenanceSource>[0],
): Record<string, unknown> | undefined {
  if (script.includes("data-commerce-assistant-cn46-popover-close")) {
    return { ok: true, marked: true };
  }
  if (script.includes("data-commerce-assistant-cn46-size-picker") && script.includes("alreadyAdded")) {
    return { ok: true, marked: true };
  }
  if (script.includes("filtered: true")) return { ok: true, filtered: true };
  if (script.includes("cleared: editable.textContent === ''")) return { ok: true, cleared: true };
  if (script.includes("cn-size-group-missing")) return { ok: true, marked: true };
  if (script.includes("cn46-option-missing")) {
    return { ok: true, marked: true, selected: true };
  }
  if (script.includes("data-commerce-assistant-cn46-size-outside")) return { ok: true, marked: true };
  if (script.includes("added: true, sizes")) return { ok: true, added: true, sizes: ["cn32", "cn46"] };
  if (script.includes('const action = "expand"')) return { ok: true, expanded: true };
  if (script.includes('const action = "all-colors"')) return { ok: true, selected: true };
  if (script.includes('const action = "color"')) return { ok: true, marked: true, selected: true };
  if (script.includes('const action = "size"')) return { ok: true, marked: true, selected: true };
  if (script.includes('const action = "fill"')) {
    return { ok: true, priceMarked: true, applyMarked: true };
  }
  if (script.includes("mode: 'all-colors-cn46'")) return { ok: true, mode: "all-colors-cn46" };
  if (script.includes("const sizeState = JSON.parse")) return { ok: true, missing: [] };
  if (script.includes("const values = new Map") && script.includes("stock-modal-still-open")) {
    return { ok: true, missing: [] };
  }
  if (script.includes("const mismatches = []") && script.includes("/spmp/product/inventory/query")) {
    return {
      ok: true,
      cn46Ready: true,
      stockReady: true,
      mismatches: [],
      ...maintenanceVerification(plan),
    };
  }
  if (script.includes("/spmp/product/inventory/update")) return { ok: true };
  return undefined;
}

function targetAwareRunner(
  stores: Record<string, { targetId: string; platformStoreId: string }>,
  options: {
    clickFailures?: number;
    targetNotFoundAfterEditorBinding?: boolean;
    targetCdpErrorAfterEditorBinding?: boolean;
    replacementTargetId?: string;
    recoveredRevisionId?: string;
    /** 媒体表每行每个上传位里已落位的图片数；上传时会按 selector 累加。 */
    mediaSlots?: number[][];
    /** 媒体表每行显示的颜色名，用来按颜色身份定位行而不是按行号猜。 */
    mediaColors?: string[];
    /** 置为 true 时模拟「页面只收下部分图片」：上传不改变已落位张数。 */
    mediaSlotsFrozen?: boolean;
    /** 包装信息表回读结果；unit 是页面为该行显示的长度单位。 */
    packageRows?: Array<{ weight: string | null; size: string[]; unit?: string | null }>;
    /** 规格页当前已经选中的主规格值。 */
    variantValues?: string[];
    /** 自定义颜色提交后被 SHEIN 规范化成的页面显示值。 */
    customVariantLabels?: Record<string, string>;
    /** 选中这么多个值后，用遗留弹层模拟下一行控件被遮挡。 */
    blockedVariantControlAfter?: number;
  } = {},
) {
  const calls: string[][] = [];
  const editorIdentities = new Map<string, { revisionId: string; productCode: string }>();
  const variantValues = options.variantValues ? [...options.variantValues] : undefined;
  let pendingCustomVariant: string | undefined;
  let blockingSpecModal = false;
  let blockingSpecModalDismissed = false;
  let remainingClickFailures = options.clickFailures ?? 0;
  let targetNotFoundRaised = false;
  const run = vi.fn(async (args: string[]) => {
    calls.push(args);
    if (args[0] === "store") {
      return { ok: true, data: { reused: false } };
    }
    const storeId = args[args.indexOf("--store-id") + 1];
    const store = storeId ? stores[storeId] : undefined;
    const targetId = targetNotFoundRaised
      ? options.replacementTargetId ?? store?.targetId
      : store?.targetId;
    if (args[1] === "click") {
      if (remainingClickFailures > 0) {
        remainingClickFailures -= 1;
        throw new StoreRequestError("ziniao_cli_failed", "page click failed: ELEMENT_NOT_INTERACTABLE", 409);
      }
      if (args.includes("[data-commerce-assistant-blank]") && pendingCustomVariant && variantValues) {
        variantValues.push(options.customVariantLabels?.[pendingCustomVariant] ?? pendingCustomVariant);
        pendingCustomVariant = undefined;
      }
      if (args.includes("[data-commerce-assistant-spec-modal]")) {
        blockingSpecModal = false;
        blockingSpecModalDismissed = true;
      }
      return { ok: true, data: { clicked: true } };
    }
    if (args[1] === "upload") {
      if (options.mediaSlots && !options.mediaSlotsFrozen) {
        const selector = String(args[args.indexOf("--selector") + 1] ?? "");
        const rowIndex = Number(/tr:nth-child\((\d+)\)/.exec(selector)?.[1] ?? "0") - 1;
        const columnIndex = Number(/td:nth-child\((\d+)\)/.exec(selector)?.[1] ?? "0") - 1;
        const files = args.filter((_, index) => index > 0 && args[index - 1] === "--file").length;
        const row = options.mediaSlots[rowIndex];
        if (row && columnIndex >= 0) row[columnIndex] = (row[columnIndex] ?? 0) + files;
      }
      return { ok: true, data: { confirmationRequired: false, attached: true } };
    }
    if (args[1] === "input") return { ok: true, data: { typed: true } };
    if (args[1] === "visit") return pageEnvelope({ navigated: true }, targetId);
    const script = String(args[args.indexOf("--script") + 1] ?? "");
    if ((options.targetNotFoundAfterEditorBinding || options.targetCdpErrorAfterEditorBinding)
      && !targetNotFoundRaised &&
      editorIdentities.has(storeId ?? "") && script.includes("commerceAssistantRevisionId") &&
      !script.includes("bodyText: document.body")) {
      targetNotFoundRaised = true;
      throw new StoreRequestError(
        "ziniao_cli_failed",
        options.targetCdpErrorAfterEditorBinding
          ? "ZClaw 工具调用失败 [CDP_ERROR]: Browser automation failed"
          : "TARGET_NOT_FOUND",
        409,
      );
    }
    if (script.includes("bodyText: document.body")) {
      const editorIdentity = editorIdentities.get(storeId ?? "") ?? { revisionId: "", productCode: "" };
      return pageEnvelope({
        url: "https://sellerhub.shein.com/#/spmp/commoditiesInfo?id=1",
        bodyText: `${store?.platformStoreId ?? storeId} 已选分类 女士单鞋`,
        ...editorIdentity,
        ...(targetNotFoundRaised && options.recoveredRevisionId
          ? { revisionId: options.recoveredRevisionId }
          : {}),
      }, targetId);
    }
    if (script.includes("dataset.commerceAssistantRevisionId =")) {
      const revisionLiteral = /commerceAssistantRevisionId = ("(?:[^"\\]|\\.)*")/.exec(script)?.[1];
      const productLiteral = /commerceAssistantProductCode = ("(?:[^"\\]|\\.)*")/.exec(script)?.[1];
      editorIdentities.set(storeId ?? "", {
        revisionId: revisionLiteral ? JSON.parse(revisionLiteral) as string : "",
        productCode: productLiteral ? JSON.parse(productLiteral) as string : "",
      });
      return pageEnvelope({ marked: true }, targetId);
    }
    if (script.includes("commerceAssistantRevisionId")) {
      return pageEnvelope(editorIdentities.get(storeId ?? "") ?? { revisionId: "", productCode: "" }, targetId);
    }
    // 编辑器脚本里也带 location.href，所以要在页面状态之前判断。
    if (script.includes("hasAttributeForm")) return pageEnvelope({ ok: true, hasAttributeForm: true }, targetId);
    if (script.includes("location.href")) {
      return pageEnvelope({
        url: "https://sellerhub.shein.com/#/spmp/commoditiesInfo?id=1",
        bodyText: `${store?.platformStoreId ?? storeId} 已选分类 女士单鞋`,
      }, targetId);
    }
    if (script.includes("flattenTree")) {
      return pageEnvelope({ ok: true, categories: [{ id: "1881", label: "女士乐福鞋", leaf: true }] }, targetId);
    }
    if (script.includes("needsSwitch")) return pageEnvelope({ needsSwitch: false }, targetId);
    if (script.includes("data-commerce-assistant-tab")) return pageEnvelope({ found: true, active: true }, targetId);
    if (variantValues && script.includes("emptyRows") && script.includes("specContentRow")) {
      return pageEnvelope({
        found: true,
        rows: [{ axisLabel: "颜色", values: [...variantValues], emptyRows: 1 }],
      }, targetId);
    }
    if (variantValues && script.includes("elementFromPoint") && script.includes("data-commerce-assistant-spec")) {
      const blocked = options.blockedVariantControlAfter === variantValues.length
        && !blockingSpecModalDismissed;
      if (blocked) blockingSpecModal = true;
      return pageEnvelope(blocked
        ? { found: false, reason: "not-hittable" }
        : { found: true }, targetId);
    }
    if (variantValues && script.includes("data-commerce-assistant-spec-modal")) {
      return pageEnvelope(blockingSpecModal
        ? { found: true, message: "请核实【颜色】中已填写属性值是否符合格式规范" }
        : { found: false }, targetId);
    }
    if (variantValues && script.includes("optionCount") && script.includes("so-select-option")) {
      return pageEnvelope({ open: true, optionCount: 1 }, targetId);
    }
    if (variantValues && script.includes("const target = normalize(") && script.includes("popup-closed")) {
      const literal = /const target = normalize\(("(?:[^"\\]|\\.)*")\)/.exec(script)?.[1];
      const label = literal ? JSON.parse(literal) as string : "";
      if (options.customVariantLabels?.[label]) {
        pendingCustomVariant = label;
        return pageEnvelope({ state: "no-match" }, targetId);
      }
      if (label) variantValues.push(label);
      return pageEnvelope({ state: "clicked", text: label }, targetId);
    }
    if (script.includes("priceWritten")) {
      return pageEnvelope({ state: "written", rowCount: 2, priceWritten: 2, skuWritten: 2 }, targetId);
    }
    if (script.includes("data-commerce-assistant-stock-confirm")) {
      return pageEnvelope({ state: "filled", confirmMarked: true }, targetId);
    }
    if (script.includes("data-commerce-assistant-stock")) return pageEnvelope({ state: "marked" }, targetId);
    if (script.includes("diff.push")) return pageEnvelope({ state: "verified", rowCount: 2, diff: [] }, targetId);
    if (script.includes("so-select-option")) return pageEnvelope({ state: "marked" }, targetId);
    if (script.includes("packageCheckBatchFillError")) {
      if (script.includes("byPlaceholder")) return pageEnvelope({ state: "filled", written: 4 }, targetId);
      if (script.includes("so-select")) return pageEnvelope({ state: "marked", current: "单位" }, targetId);
      return pageEnvelope({ state: "marked", collapsed: true }, targetId);
    }
    if (script.includes(":packageSize")) {
      return pageEnvelope({ state: "read", rows: options.packageRows ?? [] }, targetId);
    }
    if (script.includes("#media_info")) {
      return pageEnvelope({
        state: "read",
        rows: (options.mediaSlots ?? []).map((counts, index) => ({
          color: options.mediaColors?.[index] ?? `颜色${index + 1}`,
          counts,
        })),
      }, targetId);
    }
    if (script.includes("so-modal-panel")) return pageEnvelope({ state: "none", remaining: 0 }, targetId);
    if (script.includes("soui-select")) return pageEnvelope({ found: true }, targetId);
    if (script.includes("mismatches")) {
      return pageEnvelope({ verified: true, mismatches: [], attachedMedia: ["shoe.jpg"] }, targetId);
    }
    return pageEnvelope({ found: false }, targetId);
  });
  return { run, calls };
}

function pageEnvelope(value: unknown, targetId?: string) {
  return {
    ok: true,
    data: { result: JSON.stringify(value), ...(targetId ? { targetId } : {}) },
  };
}

function pageResult(value: unknown) {
  return { ok: true, data: { result: JSON.stringify(value), targetId: "target-1" } };
}

describe("long-running page command timeouts", () => {
  test("resolveZiniaoCliTimeoutMs grants buffer beyond explicit --timeout arg", () => {
    expect(resolveZiniaoCliTimeoutMs(["page", "exec"], ziniaoCliTimeoutDefaultMs)).toBe(ziniaoCliTimeoutDefaultMs);
    expect(resolveZiniaoCliTimeoutMs(["page", "exec", "--timeout", "180000"], ziniaoCliTimeoutDefaultMs)).toBe(210_000);
    expect(resolveZiniaoCliTimeoutMs(["page", "exec", "--timeout", "180000"], ziniaoCliTimeoutDefaultMs, 5_000)).toBe(5_000);
  });

  test("fetchSheinTrendingProducts allows >60s execution when CLI --timeout 180000 is used", async () => {
    vi.useFakeTimers();
    try {
      const payload = {
        ok: true,
        site: "US",
        categoryLabel: "女鞋",
        statisticsPeriod: "2026-12-01~2026-12-07",
        collectedAt: "2026-12-20T00:00:00.000Z",
        items: [{
          rank: 1,
          productId: "spu-1",
          title: "Mesh Bow Heels",
          priceUsd: 24.99,
          imageUrl: "https://img.ltwebstatic.com/a.jpg",
          detailUrl: "https://us.shein.com/a-p-1.html",
        }],
      };
      const run = vi.fn(async (args: string[]) => {
        if (args[0] === "store" && args[1] === "list") {
          return { ok: true, data: { list: [{ browserId: "zn-1", storeName: "紫鸟女鞋一店", state: "running" }] } };
        }
        if (args[0] === "store" && args[1] === "open") {
          return { ok: true, data: { browserId: "zn-1", platformStoreId: "GS10001" } };
        }
        if (args[0] === "page" && args[1] === "exec" && args.includes("180000")) {
          return await new Promise((resolve) => {
            setTimeout(() => resolve(pageEnvelope(payload, "target-1")), 75_000);
          });
        }
        if (args[0] === "page" && args[1] === "exec") {
          return pageEnvelope({ url: "https://sellerhub.shein.com/#/spmp/market-analysis", bodyText: "GS10001" }, "target-1");
        }
        return { ok: true, data: {} };
      });
      const adapter = createZiniaoStoreAdapter({ run }, { loginWaitMs: 0 });
      const pending = adapter.fetchSheinTrendingProducts!({
        storeId: "store-1",
        platformStoreId: "GS10001",
        profileDirectory: "/unused",
        visible: false,
        externalStoreId: "zn-1",
        externalStoreName: "紫鸟女鞋一店",
        limit: 50,
      });
      await vi.advanceTimersByTimeAsync(75_500);
      await expect(pending).resolves.toMatchObject({
        items: [expect.objectContaining({ productId: "spu-1" })],
      });
    } finally {
      vi.useRealTimers();
    }
  });
});
