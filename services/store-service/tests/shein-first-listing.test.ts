import { publicationSkcMediaSlots } from "../src/ziniao-browser.js";
import { runInNewContext } from "node:vm";
import type { FirstListingTarget } from "@commerce/publishing-contracts";
import { describe, expect, it } from "vitest";
import {
  firstListingEditorScript, firstListingInventoryScript, firstListingRowScript, firstListingShelfDialogScript,
  uniformFirstListingQuote, type NegotiationTicket,
} from "../src/shein-first-listing.js";

const target: FirstListingTarget = {
  spu: "spu", productCode: "code", submittedAt: "2026-12-13T06:00:00Z", warehouse: "零界限-美东JFK",
  pads: [], galleries: [], skus: [
    { storeSku: "red-35", color: "红色", size: 35, priceCents: 2000, inventory: 1 },
    { storeSku: "red-36", color: "红色", size: 36, priceCents: 2001, inventory: 100 },
    { storeSku: "white-35", color: "白", size: 35, priceCents: 2000, inventory: 1 },
  ],
};
const red: NegotiationTicket = { spu: "spu", skc: "skc-1", id: "ticket-1", color: "红", status: "accepted",
  items: [{ skuId: "platform-1", size: 35, amountCents: 2700 }, { skuId: "platform-2", size: 36, amountCents: 2700 }] };
const white: NegotiationTicket = { spu: "spu", skc: "skc-2", id: "ticket-2", color: "白色", status: "actionable",
  items: [{ skuId: "platform-3", size: 35, amountCents: 2700 }] };

describe("SHEIN 首次上架议价", () => {
  it("只从商品行读取明确标为整款的核价", () => {
    const read = (text: string) => JSON.parse(runInNewContext(firstListingRowScript(target, "待上线"), {
      document: {
        querySelector: () => ({ querySelectorAll: () => [{
          innerText: `SPU：spu 供方货号：code 待上线 ${text}`, getClientRects: () => [{}], querySelectorAll: () => [],
        }] }),
        querySelectorAll: () => [{ innerText: "待上线" }],
      },
    }));
    expect(read("SKU：platform-1 平台建议价：USD 27.00")).toMatchObject({ pendingListing: true });
    expect(read("SKU：platform-1 平台建议价：USD 27.00")).not.toHaveProperty("quoteCents");
    expect(read("整款核价：USD 27.00")).toMatchObject({ quoteCents: 2700 });
  });

  it("按完整颜色和尺码集合识别共同价", () => {
    expect(uniformFirstListingQuote(target, [white, red])).toBe(2700);
  });

  it("报价有差异、缺项、混入其他款规格或重复 SKU 时无法生成整款价", () => {
    expect(uniformFirstListingQuote(target, [red])).toBeUndefined();
    const item = white.items[0]!;
    for (const override of [{ amountCents: 2699 }, { amountCents: null }, { size: 36 }, { skuId: "platform-1" }]) {
      expect(uniformFirstListingQuote(target, [red, { ...white, items: [{ ...item, ...override }] }])).toBeUndefined();
    }
  });
});

describe("SHEIN 首次上架复色", () => {
  it("平台省略颜色末尾的色字时仍能确认原图顺序和垫图已删除", async () => {
    const pads = [1, 2, 3].map((index) => ({ resourceId: `pad-${index}`, platformImageId: `/pad-${index}`, color: "米白色" }));
    const images = ["/original-1", "/original-2"];
    const product = { ...target, pads, galleries: [{ color: "米白", platformImageIds: [...pads.map((pad) => pad.platformImageId), ...images] }] };
    const readEditor = (color: string, visibleImages: string[]) => runInNewContext(firstListingEditorScript({
      ...product, galleries: product.galleries.map((gallery) => ({ ...gallery, color: "米白色" })),
    }, "read"), {
      URL, URLSearchParams,
      location: { hash: "#/spmp/commoditiesInfo/edit/spu", href: "https://sellerhub.shein.com", origin: "https://sellerhub.shein.com" },
      document: { querySelector: () => ({ value: "code" }), querySelectorAll: () => [{ children: [
        { innerText: `${color}\nSKC：skc-1` }, {}, { querySelectorAll: () => visibleImages.map((id) => ({ src: `https://images.example${id}` })) },
      ] }] },
    });
    expect(JSON.parse(readEditor("米白", images))).toMatchObject({ recolorMatches: true });
    expect(JSON.parse(readEditor("浅灰", images))).toMatchObject({ recolorMatches: false });
    expect(JSON.parse(readEditor("米白色", [...images].reverse()))).toMatchObject({ recolorMatches: false });

    const readInventory = await runInNewContext(firstListingInventoryScript(product), {
      URL, document: { baseURI: "https://sellerhub.shein.com" },
      fetch: async (path: string) => ({ ok: true, json: async () => ({ code: 0,
        info: path.endsWith("get_product_detail") ? { spu_name: "spu", supplier_code: "code", on_way_document: false,
          skc_list: [{ image_info: { image_info_list: images.map((id, index) => ({
            image_type: 2, image_sort: index, image_url: `https://images.example${id}`,
          })) } }],
        } : {},
      }) }),
    });
    expect(JSON.parse(readInventory)).toMatchObject({ recolorVerified: true });
  });
});

describe("SHEIN 美国站上架结果", () => {
  it("每个有库存的颜色都上架后才确认整款完成", () => {
    const colors = [["红色", "上架", true], ["白色", "待上架", true]] as const;
    expect(readShelf(colors)).toMatchObject({ ok: true, listed: false, anyListed: true, held: false });
    expect(readShelf([colors[0], ["白色", "已上架", true]])).toMatchObject({ ok: true, listed: true });
    expect(readShelf([colors[0]])).toMatchObject({ ok: false });
  });

  it("零库存颜色无需出现为可售，已勾选但尚未上架的颜色仍不能视为已上架", () => {
    const zeroStockWhite = { ...target, skus: target.skus.map((sku) => ({ ...sku, inventory: sku.color === "白" ? 0 : sku.inventory })) };
    expect(readShelf([["红色", "上架", true], ["白色", "下架", false]], zeroStockWhite)).toMatchObject({ ok: true, listed: true });
    expect(readShelf([["红色", "下架", true], ["白色", "下架", true]], zeroStockWhite)).toMatchObject({ ok: true, listed: false });
  });
});

function readShelf(colors: ReadonlyArray<readonly [string, string, boolean]>, product = target) {
  const rows = colors.map(([color, status, checked]) => ({
    cells: [{ innerText: `${color}\nSKC：skc-${color}\n供方货号：code` }],
    querySelectorAll: () => [{
      getAttribute: () => null,
      querySelector: (selector: string) => selector === 'input[type="checkbox"]'
        ? { checked, disabled: false } : { innerText: `美国站（${status}）` },
    }],
  }));
  const panel = {
    innerText: "上架状态\nSPU：spu",
    getClientRects: () => [{}],
    querySelector: () => ({ innerText: "上架状态" }),
    querySelectorAll: (selector: string) => selector === "tbody tr" ? rows : [],
  };
  return JSON.parse(runInNewContext(firstListingShelfDialogScript(product), {
    document: { querySelectorAll: () => [panel] },
  }));
}

it("浏览器保留每色三次同路径上传，复色按剩余顺序逐个定位同地址垫图", () => {
  const colors = ["black", "white"];
  const groups = publicationSkcMediaSlots({
    variantAxes: [{ axisCode: "color", values: [...colors, "off"].map(valueId => ({ valueId })) }],
    media: [...colors.flatMap((colorValueId, index) => [0, 1, 2].map(slot => ({
      sourceResourceId: `library:${index}:${slot}`, sourceRole: "detail", colorValueId, assetRef: "same.png",
    }))), ...[...colors, "off"].map(colorValueId => ({ colorValueId, assetRef: "real.png", sourceRole: "detail" })),
    { colorValueId: "black", assetRef: "later.png", sourceRole: "detail", restoreAfterPads: true }],
  });
  expect(groups.map(g => g.slots.detail)).toEqual(colors.map(() => ["same.png", "same.png", "same.png", "real.png"]));
  const pads = [0, 1, 2].map(i => ({ resourceId: `library:0:${i}`, platformImageId: "/same", color: "black" }));
  const paths = ["/same", "/same", "/same", "/real"];
  const product = { ...target, pads, galleries: [{ color: "black", platformImageIds: paths }] };
  const mark = (index: number, ids: string[]) => JSON.parse(runInNewContext(firstListingEditorScript(product, "mark-pad", pads[index]!.resourceId), {
    URL, URLSearchParams,
    location: { hash: "#/spmp/commoditiesInfo/edit/spu", href: "https://sellerhub.shein.com", origin: "https://sellerhub.shein.com" },
    document: { querySelector: () => ({ value: "code" }), querySelectorAll: (selector: string) => selector.startsWith("#media") ? [{ children: [
      { innerText: "black" }, {}, { querySelectorAll: () => ids.map(id => ({
        src: "https://images.example" + id, scrollIntoView() {}, getBoundingClientRect: () => ({ x: 1, y: 1, width: 2, height: 2 }),
        parentElement: { querySelectorAll: () => [{ getAttribute: () => "删除", setAttribute() {} }] },
      })) },
    ] }] : [] },
  }));
  expect(mark(1, paths).ok).toBe(false);
  for (const i of [0, 1, 2]) expect(mark(i, paths.slice(i)).ok).toBe(true);
});
