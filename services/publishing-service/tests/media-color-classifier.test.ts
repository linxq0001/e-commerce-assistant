import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import sharp from "sharp";
import type { CollectedProduct } from "../src/collection-service-import.js";
import { classifyProductMediaByColor } from "../src/media-color-classifier.js";

const directories: string[] = [];
afterEach(async () => Promise.all(directories.splice(0).map((directory) =>
  rm(directory, { recursive: true, force: true }))));

describe("media color classifier", () => {
  test("assigns every image to a source color value and separates same-color styles", async () => {
    const directory = await mkdtemp(join(tmpdir(), "media-color-"));
    directories.push(directory);
    const definitions = [
      ["beige-bow", "#d9aa8d", "vertical"],
      ["black-bow", "#181818", "vertical"],
      ["apricot", "#c9946f", "horizontal"],
      ["black", "#181818", "horizontal"],
    ] as const;
    for (const [name, color, pattern] of definitions) {
      await createFixtureImage(join(directory, `${name}-ref.png`), color, pattern, false);
      await createFixtureImage(join(directory, `${name}-target.png`), color, pattern, false);
    }
    const product = fixtureProduct(directory, definitions.map(([valueId]) => valueId));

    const result = await classifyProductMediaByColor(product, new Date("2026-09-08T00:00:00.000Z"));

    expect(result.classification).toMatchObject({ status: "ready", colorAxisCode: "color" });
    expect(result.assignments.size).toBe(4);
    for (const [valueId] of definitions) expect(result.assignments.get(`${valueId}-target`)).toBe(valueId);
  });

  test("uses source order for identical matches and falls back when the background mask is empty", async () => {
    const directory = await mkdtemp(join(tmpdir(), "media-color-tie-"));
    directories.push(directory);
    await createSolidImage(join(directory, "first-ref.png"), "#111111");
    await createSolidImage(join(directory, "second-ref.png"), "#111111");
    await createSolidImage(join(directory, "first-target.png"), "#111111");
    await createSolidImage(join(directory, "second-target.png"), "#111111");
    const product = fixtureProduct(directory, ["first", "second"]);

    const result = await classifyProductMediaByColor(product, new Date("2026-09-08T00:00:00.000Z"));

    expect(result.assignments.get("first-target")).toBe("first");
  });

  test("marks products without a color axis as unsupported", async () => {
    const product = fixtureProduct("/unused", ["red"]);
    product.variants.axes[0] = { ...product.variants.axes[0]!, code: "size", name: "尺码" };

    const result = await classifyProductMediaByColor(product, new Date("2026-09-08T00:00:00.000Z"));

    expect(result.classification).toMatchObject({ status: "unsupported", reason: "color_axis_missing" });
    expect(result.assignments.size).toBe(0);
  });
});

function fixtureProduct(directory: string, values: string[]): CollectedProduct {
  return {
    sourceProductId: "source-1",
    archived: false,
    source: { platform: "1688", productId: "1688-1", canonicalUrl: "https://example.test/item" },
    title: { language: "zh-CN", text: "测试鞋款" },
    variants: {
      axes: [{ code: "color", name: "颜色", values: values.map((valueId) => ({ valueId, label: valueId })) }],
      skus: values.map((valueId) => ({
        sourceSkuId: `${valueId}-sku`,
        enabled: true,
        selections: [{ axisCode: "color", valueId }],
        imageResourceIds: [`${valueId}-ref`],
      })),
    },
    resources: values.flatMap((valueId, index) => [
      resource(`${valueId}-ref`, join(directory, `${valueId}-ref.png`), "sku", valueId),
      ...(index < values.length ? [resource(`${valueId}-target`, join(directory, `${valueId}-target.png`), index % 2 ? "detail" : "gallery", null)] : []),
    ]),
  };
}

function resource(
  resourceId: string,
  localPath: string,
  role: string,
  skcId: string | null,
): CollectedProduct["resources"][number] {
  return {
    resourceId,
    kind: "image",
    role,
    skcId,
    sourceUrl: "https://example.test/image.png",
    resourceRef: `${resourceId}.png`,
    localPath,
    mimeType: "image/png",
    sha256: resourceId,
    byteSize: 1,
    width: 96,
    height: 96,
  };
}

async function createFixtureImage(path: string, color: string, pattern: "vertical" | "horizontal", solid: boolean) {
  const line = pattern === "vertical"
    ? '<path d="M36 16V80 M60 16V80" stroke="#ffffff" stroke-width="6"/>'
    : '<path d="M16 36H80 M16 60H80" stroke="#ffffff" stroke-width="6"/>';
  const background = solid ? color : "#f8f5ef";
  const body = solid ? "" : `<rect x="14" y="14" width="68" height="68" rx="10" fill="${color}"/>`;
  await sharp(Buffer.from(`<svg width="96" height="96" xmlns="http://www.w3.org/2000/svg"><rect width="96" height="96" fill="${background}"/>${body}${line}</svg>`))
    .png()
    .toFile(path);
}

async function createSolidImage(path: string, color: string) {
  await sharp({ create: { width: 96, height: 96, channels: 3, background: color } }).png().toFile(path);
}
