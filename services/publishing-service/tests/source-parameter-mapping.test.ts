import { describe, expect, test } from "vitest";
import { mapSourceParameters } from "../src/source-parameter-mapping.js";

describe("source parameter mapping", () => {
  test("maps a uniquely matching 1688 material option with evidence", () => {
    expect(mapSourceParameters({
      sourceProductId: "1688-1001",
      attributes: [{ attributeId: "offer-11", name: "鞋面材质", value: "PU" }],
    }, [{
      id: "112",
      label: "鞋面材质",
      labelEn: "Upper Material",
      control: "ratio-list",
      required: true,
      requirement: "required",
      options: ["5930410", "5930411"],
      optionLabels: { "5930410": "PU / PU", "5930411": "帆布 / Canvas" },
    }])).toEqual({
      "112": {
        value: [{ optionId: "5930410", ratio: 100 }],
        source: "collected_product",
        evidenceRef: "collected-product:1688-1001#attribute:offer-11",
      },
    });
  });

  test("maps optional fields only when the source parameter exists", () => {
    expect(mapSourceParameters({
      sourceProductId: "1688-1002",
      attributes: [{ name: "风格", value: "休闲风" }],
    }, [{
      id: "101", label: "风格", control: "select", required: false,
      requirement: "recommended", options: ["casual", "formal"],
      optionLabels: { casual: "休闲 / Casual", formal: "正式 / Formal" },
    }, {
      id: "106", label: "鞋尖", control: "select", required: false,
      requirement: "optional", options: ["square"], optionLabels: { square: "方头 / Square Toe" },
    }])).toEqual({
      "101": {
        value: "casual",
        source: "collected_product",
        evidenceRef: "collected-product:1688-1002#attribute:0",
      },
    });
  });

  test("does not create empty required fields or guess ambiguous options", () => {
    expect(mapSourceParameters({ sourceProductId: "1688-1003", attributes: [] }, [{
      id: "112", label: "鞋面材质", control: "select", required: true,
      options: ["pu"], optionLabels: { pu: "PU" },
    }])).toEqual({});

    expect(mapSourceParameters({
      sourceProductId: "1688-1004",
      attributes: [{ name: "风格", value: "休闲" }],
    }, [{
      id: "101", label: "风格", control: "select", required: false,
      options: ["casual-a", "casual-b"],
      optionLabels: { "casual-a": "休闲", "casual-b": "休闲" },
    }])).toEqual({});
  });

  test("does not map a source parameter to an unknown platform field by label alone", () => {
    expect(mapSourceParameters({
      sourceProductId: "1688-1005",
      attributes: [{ name: "鞋面材质", value: "PU" }],
    }, [{
      id: "different-platform-field", label: "鞋面材质", control: "select", required: false,
      options: ["pu"], optionLabels: { pu: "PU" },
    }])).toEqual({});
  });

  test("maps a source shorthand to the platform option it prefixes", () => {
    expect(mapSourceParameters({
      sourceProductId: "1688-1006",
      attributes: [{ attributeId: "offer-20", name: "鞋面材质", value: "超纤" }],
    }, [{
      id: "112", label: "鞋面材质", control: "select", required: true,
      options: ["5930430", "5930444"],
      optionLabels: { "5930430": "PU皮革 / PU Leather", "5930444": "超纤皮革 / Microfiber Leather" },
    }])).toEqual({
      "112": {
        value: "5930444",
        source: "collected_product",
        evidenceRef: "collected-product:1688-1006#attribute:offer-20",
      },
    });
  });

  test("keeps a source shorthand unmapped when several options start with it", () => {
    expect(mapSourceParameters({
      sourceProductId: "1688-1007",
      attributes: [{ name: "鞋面材质", value: "PU" }],
    }, [{
      id: "112", label: "鞋面材质", control: "select", required: true,
      options: ["pu-leather", "pu-synthetic"],
      optionLabels: {
        "pu-leather": "PU皮革 / PU Leather",
        "pu-synthetic": "PU人造革 / PU Synthetic Leather",
      },
    }])).toEqual({});
  });
});
