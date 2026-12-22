import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import sharp from "sharp";
import type { CollectedProduct } from "../src/collection-service-import.js";
import {
  GENERATED_SKC_MEDIA_VERSION,
  generateSkcMedia,
  generatedSkcMediaDirectory,
  writeSolidSwatchImage,
} from "../src/generated-skc-media.js";
import type { MediaColorClassificationResult } from "../src/media-color-classifier.js";

const NOW = new Date("2026-09-16T00:00:00.000Z");
const directories: string[] = [];
afterEach(async () => Promise.all(directories.splice(0).map((directory) =>
  rm(directory, { recursive: true, force: true }))));

describe("generated SKC media", () => {
  test("writes a square image from the worn-scene photo and an 80x80 color swatch", async () => {
    const directory = await mkdtemp(join(tmpdir(), "generated-skc-"));
    directories.push(directory);
    await createProductPhoto(join(directory, "red-sku.png"), "#c02020", 200, 160);
    await createProductPhoto(join(directory, "red-worn.png"), "#c02020", 160, 220);
    await createProductPhoto(join(directory, "black-main.png"), "#181818", 200, 160);

    const generated = await generateSkcMedia(
      fixtureProduct(directory),
      classification({
        assignments: new Map([["red-worn", "red"], ["black-main", "black"]]),
        scenes: new Map([["red-worn", "worn"]]),
      }),
      directory,
      NOW,
    );

    const red = generated?.colors.find((color) => color.colorValueId === "red");
    // 穿戴场景图优先于主规格图，即使主规格图排在来源里更靠前。
    expect(red?.square).toMatchObject({ sourceResourceId: "red-worn", width: 160, height: 160 });
    expect(red?.square?.assetRef).toBe(join(generatedSkcMediaDirectory(directory, "source-1"), "red-square.jpg"));
    expect(red?.swatch).toMatchObject({ sourceResourceId: "red-sku", width: 80, height: 80 });
    expect(red?.swatch?.color).toBeDefined();
    expect(channelDistance(red!.swatch!.color!, "#c02020")).toBeLessThan(12);

    const square = await sharp(red!.square!.assetRef).metadata();
    expect(square.width).toBe(square.height);
    const swatch = await sharp(red!.swatch!.assetRef).metadata();
    expect([swatch.width, swatch.height]).toEqual([80, 80]);

    // 没有穿戴场景标注的颜色按「商品主图优先」选图。
    const black = generated?.colors.find((color) => color.colorValueId === "black");
    expect(black?.square).toMatchObject({ sourceResourceId: "black-main", width: 160, height: 160 });
  });

  test("keeps the applied AI square and manual swatch when reclassifying source images", async () => {
    const directory = await mkdtemp(join(tmpdir(), "generated-rerun-"));
    directories.push(directory);
    await createProductPhoto(join(directory, "red-sku.png"), "#c02020", 200, 160);
    const swatch = await writeSolidSwatchImage(generatedSkcMediaDirectory(directory, "source-1"), "red", "#123456");
    const square = { sourceResourceId: "ai-gen:chosen", assetRef: join(directory, "square.jpg"), width: 800, height: 800 };
    const generated = await generateSkcMedia(fixtureProduct(directory), classification({ assignments: new Map() }), directory, NOW, {
      version: GENERATED_SKC_MEDIA_VERSION, generatedAt: NOW.toISOString(), colors: [{ colorValueId: "red", square, swatch }],
    });
    expect(generated?.colors).toContainEqual({ colorValueId: "red", square, swatch });
    expect((await sharp(swatch.assetRef).stats()).channels.map((channel) => channel.mean)).toEqual([18, 52, 86]);
  });

  test("records an empty result instead of failing when source images cannot be read", async () => {
    const directory = await mkdtemp(join(tmpdir(), "generated-missing-"));
    directories.push(directory);

    const generated = await generateSkcMedia(
      fixtureProduct(directory),
      classification({ assignments: new Map([["red-worn", "red"]]) }),
      directory,
      NOW,
    );

    // 读不到图片时不写入指向坏文件的路径，但记录一次生成结果，避免重复重试。
    expect(generated).toMatchObject({ version: GENERATED_SKC_MEDIA_VERSION, colors: [] });
  });

  test("extracts swatch color guided by color label when worn background dominates", async () => {
    const directory = await mkdtemp(join(tmpdir(), "generated-label-guided-"));
    directories.push(directory);
    // 模拟人物肤色腿(#edae8d)与背景墙面灰(#b3b2ac)面积大于黑色/酒红色鞋子本身的场景。
    await sharp(Buffer.from(
      `<svg width="200" height="200" xmlns="http://www.w3.org/2000/svg">`
      + `<rect width="200" height="200" fill="#f2efe9"/>`
      + `<rect x="20" y="20" width="160" height="160" fill="#edae8d"/>`
      + `<rect x="75" y="120" width="50" height="45" fill="#181818"/>`
      + `</svg>`,
    )).png().toFile(join(directory, "black-bow-sku.png"));
    await sharp(Buffer.from(
      `<svg width="200" height="200" xmlns="http://www.w3.org/2000/svg">`
      + `<rect width="200" height="200" fill="#e6e4e0"/>`
      + `<rect x="25" y="25" width="150" height="150" fill="#b3b2ac"/>`
      + `<rect x="75" y="120" width="50" height="45" fill="#6b1620"/>`
      + `</svg>`,
    )).png().toFile(join(directory, "wine-bow-sku.png"));

    const product: CollectedProduct = {
      sourceProductId: "source-guided",
      archived: false,
      source: { platform: "1688", productId: "1688-guided", canonicalUrl: "https://example.test/guided" },
      title: { language: "zh-CN", text: "蝴蝶结高跟鞋" },
      variants: {
        axes: [{
          code: "color",
          name: "颜色",
          values: [
            { valueId: "black-bow", label: "黑色（蝴蝶结）" },
            { valueId: "wine-bow", label: "酒红色（蝴蝶结）" },
          ],
        }],
        skus: [],
      },
      resources: [
        resource("black-bow-sku", join(directory, "black-bow-sku.png"), "sku", "black-bow"),
        resource("wine-bow-sku", join(directory, "wine-bow-sku.png"), "sku", "wine-bow"),
      ],
    };

    const generated = await generateSkcMedia(
      product,
      classification({
        assignments: new Map([["black-bow-sku", "black-bow"], ["wine-bow-sku", "wine-bow"]]),
      }),
      directory,
      NOW,
    );

    const black = generated?.colors.find((color) => color.colorValueId === "black-bow");
    const wine = generated?.colors.find((color) => color.colorValueId === "wine-bow");
    expect(black?.swatch?.color).toBeDefined();
    expect(channelDistance(black!.swatch!.color!, "#181818")).toBeLessThan(15);
    expect(wine?.swatch?.color).toBeDefined();
    expect(channelDistance(wine!.swatch!.color!, "#6b1620")).toBeLessThan(20);
  });

  test("drops previously generated files for colors that no longer have images", async () => {
    const directory = await mkdtemp(join(tmpdir(), "generated-prune-"));
    directories.push(directory);
    await createProductPhoto(join(directory, "red-sku.png"), "#c02020", 200, 160);
    await createProductPhoto(join(directory, "black-main.png"), "#181818", 200, 160);
    const product = fixtureProduct(directory);
    const both = await generateSkcMedia(
      product,
      classification({ assignments: new Map([["red-sku", "red"], ["black-main", "black"]]) }),
      directory,
      NOW,
    );
    expect(both?.colors).toHaveLength(2);

    const onlyRed = await generateSkcMedia(
      product,
      classification({ assignments: new Map([["red-sku", "red"]]) }),
      directory,
      NOW,
    );

    expect(onlyRed?.colors.map((color) => color.colorValueId)).toEqual(["red"]);
    await expect(sharp(join(generatedSkcMediaDirectory(directory, "source-1"), "black-square.jpg")).metadata())
      .rejects.toBeDefined();
  });
});

function classification(input: {
  assignments: Map<string, string>;
  scenes?: Map<string, "worn" | "flat">;
}): MediaColorClassificationResult {
  return {
    assignments: input.assignments,
    ...(input.scenes ? { scenes: input.scenes } : {}),
    classification: {
      version: 1,
      status: "ready",
      colorAxisCode: "color",
      completedAt: NOW.toISOString(),
    },
  };
}

function fixtureProduct(directory: string): CollectedProduct {
  return {
    sourceProductId: "source-1",
    archived: false,
    source: { platform: "1688", productId: "1688-1", canonicalUrl: "https://example.test/item" },
    title: { language: "zh-CN", text: "测试鞋款" },
    variants: {
      axes: [{
        code: "color",
        name: "颜色",
        values: [{ valueId: "red", label: "红色" }, { valueId: "black", label: "黑色" }],
      }],
      skus: ["red", "black"].map((valueId) => ({
        sourceSkuId: `${valueId}-sku`,
        enabled: true,
        selections: [{ axisCode: "color", valueId }],
        imageResourceIds: [`${valueId}-sku`],
      })),
    },
    resources: [
      resource("red-sku", join(directory, "red-sku.png"), "sku", "red"),
      resource("red-worn", join(directory, "red-worn.png"), "gallery", null),
      resource("black-sku", join(directory, "black-sku.png"), "sku", "black"),
      resource("black-main", join(directory, "black-main.png"), "main", null),
    ],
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
    width: 200,
    height: 160,
  };
}

/** 浅色背景上的纯色商品，用来验证主体取色会剔除四角背景。 */
async function createProductPhoto(path: string, color: string, width: number, height: number) {
  const body = `<rect x="${width * 0.2}" y="${height * 0.2}" width="${width * 0.6}" height="${height * 0.6}" rx="8" fill="${color}"/>`;
  await sharp(Buffer.from(
    `<svg width="${width}" height="${height}" xmlns="http://www.w3.org/2000/svg">`
    + `<rect width="${width}" height="${height}" fill="#f7f4ef"/>${body}</svg>`,
  )).png().toFile(path);
}

function channelDistance(left: string, right: string): number {
  const channels = (value: string) => [1, 3, 5].map((offset) => Number.parseInt(value.slice(offset, offset + 2), 16));
  return Math.max(...channels(left).map((value, index) => Math.abs(value - channels(right)[index]!)));
}
