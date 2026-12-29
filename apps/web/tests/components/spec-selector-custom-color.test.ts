import { describe, expect, test } from "vitest";
import {
  customVariantValueToken,
  variantAxesFromMapping,
  variantMappingFromAxes,
  type SourceVariants,
} from "../../src/components/publishing/spec-selector/spec-selector-helpers.js";

const variants: SourceVariants = {
  axes: [
    {
      code: "color",
      name: "颜色",
      values: [
        { valueId: "c1", label: "黑色内增高4cm升级版" },
        { valueId: "c2", label: "棕色内增高4cm升级版" },
      ],
    },
  ],
  skus: [],
};

describe("draft color custom name mapping", () => {
  test("restores custom color labels from saved variantAxes and serializes edited custom names", () => {
    const restored = variantMappingFromAxes([
      {
        axisCode: "color",
        sourceName: "颜色",
        platformAttributeId: "27",
        platformAttributeLabel: "颜色",
        values: [
          {
            valueId: "c1",
            sourceLabel: "黑色内增高4cm升级版",
            platformValueId: "",
            platformValueLabel: "Black-4cm",
            platformValueSource: "custom",
          },
          {
            valueId: "c2",
            sourceLabel: "棕色内增高4cm升级版",
            platformValueId: "opt-brown",
            platformValueLabel: "棕色",
            platformValueSource: "enum",
          },
        ],
      },
    ]);

    expect(restored.color?.values).toEqual({
      c1: customVariantValueToken,
      c2: "opt-brown",
    });
    expect(restored.color?.customLabels).toEqual({
      c1: "Black-4cm",
    });

    const updatedMapping = {
      ...restored,
      color: {
        attributeId: "27",
        values: { c1: customVariantValueToken, c2: customVariantValueToken },
        customLabels: { c1: "Classic Black", c2: "Chestnut Brown" },
      },
    };

    const serialized = variantAxesFromMapping(variants, updatedMapping, undefined, undefined);
    expect(serialized[0]?.values).toEqual([
      {
        valueId: "c1",
        sourceLabel: "黑色内增高4cm升级版",
        platformValueId: "",
        platformValueLabel: "Classic Black",
        platformValueSource: "custom",
      },
      {
        valueId: "c2",
        sourceLabel: "棕色内增高4cm升级版",
        platformValueId: "",
        platformValueLabel: "Chestnut Brown",
        platformValueSource: "custom",
      },
    ]);
  });
});
