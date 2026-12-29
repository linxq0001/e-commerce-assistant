import { describe, expect, it } from "vitest";
import { buildDraftRevisionPayload } from "../../src/components/publishing/spec-selector/build-draft-revision-payload.js";

describe("buildDraftRevisionPayload", () => {
  it("converts full draft form data into the JSON revision payload", () => {
    const form = new FormData();
    form.set("productCode", "1096529874518");
    form.set("productCodeSource", "collected_product");
    form.set("title", "Women's Glossy Bow-Strap Mary Janes");
    form.set("description", "Classic glossy Mary Jane flats.");
    form.set("searchKeywordsText", "mary jane flats, ballet flats\nbow flats，office flats, ");
    form.set("categoryId", "1881");
    form.set("shipFrom", "CN");
    form.set("warehouse", "WH-1");
    form.set("currency", "USD");
    form.set("logisticsTemplate", "LT-1");
    form.set("serviceTemplate", "ST-1");

    // SKUs
    form.append("skuSourceId", "sku-1");
    form.append("skuName", "Black 37");
    form.append("skuSourceId", "sku-2");
    form.append("skuName", "Black 38");
    form.append("enabledSkuId", "sku-1");
    form.set("unifiedPrice", "29.90");
    form.set("unifiedInventory", "15");

    // Dynamic fields + AI confirmation + package weight override
    form.set(
      "dynamicFieldsJson",
      JSON.stringify({
        material: { value: "pu", source: "ai_suggestion" },
        weight_field: { value: 400, source: "ai_suggestion" },
      }),
    );
    form.append("dynamicFieldId", "material");
    form.set("dynamicFieldControl-material", "select");
    form.append("dynamic-material", "pu");
    form.append("dynamicConfirm", "material");
    form.append("packageWeightFieldId", "weight_field");

    // Package weight & dimensions
    form.set("packageWeight", "520");
    form.set("packageLength", "28");
    form.set("packageWidth", "16");
    form.set("packageHeight", "10");
    form.set("packageDimensionsSource", "manual");

    // Media, variant axes, first-listing pads
    form.set("mediaSelectionJson", JSON.stringify([{ sourceResourceId: "res-1" }, { sourceResourceId: " " }]));
    form.set("variantAxesJson", JSON.stringify([{ axisCode: "color", values: [] }]));
    form.set("hasFirstListingPads", "1");
    form.append("firstListingPadResourceId", "pad-1");
    form.append("firstListingPadResourceId", "pad-2");

    const payload = buildDraftRevisionPayload(form);

    expect(payload).toEqual({
      productCode: { value: "1096529874518", source: "collected_product" },
      title: { value: "Women's Glossy Bow-Strap Mary Janes" },
      description: { value: "Classic glossy Mary Jane flats." },
      searchKeywords: {
        value: ["mary jane flats", "ballet flats", "bow flats", "office flats"],
      },
      categoryId: "1881",
      dynamicFields: {
        material: { value: "pu", source: "manual" },
        weight_field: { value: 520, source: "manual" },
      },
      package: {
        weightGrams: 520,
        dimensionsCm: { length: 28, width: 16, height: 10 },
        dimensionsSource: "manual",
      },
      media: [{ sourceResourceId: "res-1" }],
      variantAxes: [{ axisCode: "color", values: [] }],
      firstListingPadResourceIds: ["pad-1", "pad-2"],
      defaults: {
        shipFrom: "CN",
        warehouse: "WH-1",
        currency: "USD",
        logisticsTemplate: "LT-1",
        serviceTemplate: "ST-1",
      },
      skus: [
        {
          sourceSkuId: "sku-1",
          name: "Black 37",
          enabled: true,
          inventory: 15,
          price: { amount: "29.90", confirmed: true },
        },
        {
          sourceSkuId: "sku-2",
          name: "Black 38",
          enabled: false,
          inventory: 15,
          price: { amount: "29.90", confirmed: true },
        },
      ],
    });
  });

  it("omits optional fields when missing and clears empty unifiedPrice", () => {
    const form = new FormData();
    form.set("productCode", "123");
    form.set("title", "Title");
    form.set("description", "Desc");
    form.set("categoryId", "1881");
    form.append("skuSourceId", "sku-1");
    form.append("skuName", "Default");
    form.append("enabledSkuId", "sku-1");
    form.set("unifiedPrice", "   ");
    form.set("packageLength", "20");
    form.set("packageWidth", "10");

    const payload = buildDraftRevisionPayload(form);

    expect(payload.searchKeywords).toBeUndefined();
    expect(payload.package).toBeUndefined();
    expect(payload.media).toBeUndefined();
    expect(payload.variantAxes).toBeUndefined();
    expect(payload.firstListingPadResourceIds).toBeUndefined();
    expect(payload.skus).toEqual([
      {
        sourceSkuId: "sku-1",
        name: "Default",
        enabled: true,
        price: null,
      },
    ]);
  });
});
