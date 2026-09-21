import { describe, expect, test } from "vitest";
import { publicationSkcMediaSlots } from "../src/ziniao-browser.js";

const variantAxes = [{
  axisCode: "color",
  values: [
    { valueId: "red", sourceLabel: "红色" },
    { valueId: "black", sourceLabel: "黑色" },
  ],
}];

describe("SKC media slot planning", () => {
  test("fills square and swatch slots from generated SKC media", () => {
    const slots = publicationSkcMediaSlots({
      variantAxes,
      media: [
        { assetRef: "/source/red-sku.jpg", colorValueId: "red", sourceRole: "sku" },
        { assetRef: "/source/red-gallery.jpg", colorValueId: "red", sourceRole: "gallery" },
        { assetRef: "/source/black-gallery.jpg", colorValueId: "black", sourceRole: "gallery" },
      ],
      generatedSkcMedia: {
        version: 1,
        generatedAt: "2026-09-16T00:00:00.000Z",
        colors: [
          {
            colorValueId: "red",
            square: { assetRef: "/generated/red-square.jpg", width: 1200, height: 1200, sourceResourceId: "red-worn" },
            swatch: { assetRef: "/generated/red-swatch.png", width: 80, height: 80, sourceResourceId: "red-sku", color: "#c02020" },
          },
        ],
      },
    });

    const red = slots.find((slot) => slot.colorValueId === "red");
    expect(red?.slots.detail).toEqual(["/source/red-sku.jpg"]);
    expect(red?.slots.square).toEqual(["/generated/red-square.jpg"]);
    expect(red?.slots.swatch).toEqual(["/generated/red-swatch.png"]);
    // 没有生成图的黑色的仍按来源图片兜底，不被生成图覆盖。
    const black = slots.find((slot) => slot.colorValueId === "black");
    expect(black?.slots.square).toEqual(["/source/black-gallery.jpg"]);
    expect(black?.slots.swatch).toEqual([]);
  });

  test("keeps gallery fallback when only one generated slot exists", () => {
    const slots = publicationSkcMediaSlots({
      variantAxes,
      media: [
        { assetRef: "/source/red-detail.jpg", colorValueId: "red", sourceRole: "detail" },
        { assetRef: "/source/red-gallery.jpg", colorValueId: "red", sourceRole: "gallery" },
      ],
      generatedSkcMedia: {
        colors: [{ colorValueId: "red", swatch: { assetRef: "/generated/red-swatch.png" } }],
      },
    });

    const red = slots.find((slot) => slot.colorValueId === "red");
    expect(red?.slots.detail).toEqual(["/source/red-detail.jpg"]);
    expect(red?.slots.square).toEqual(["/source/red-gallery.jpg"]);
    expect(red?.slots.swatch).toEqual(["/generated/red-swatch.png"]);
  });

  test("drops a color whose source images were removed from the draft", () => {
    const slots = publicationSkcMediaSlots({
      variantAxes,
      media: [],
      generatedSkcMedia: {
        colors: [{ colorValueId: "red", square: { assetRef: "/generated/red-square.jpg" } }],
      },
    });

    expect(slots).toEqual([]);
  });
});
