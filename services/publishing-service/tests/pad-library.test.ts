import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, vi } from "vitest";
import { close, listen } from "../../../tests/support/http-service.js";
import { createPng } from "../../../tests/support/media-fixtures.js";
import { libraryPad, libraryPath, uploadPadImage } from "../src/pad-library.js";
import type { PlatformProductContent } from "../src/platform-products.js";
import { prepareLibraryMedia } from "../src/platform-draft-publication.js";
import { hasOrderedPadReceipts } from "../src/publication-lifecycle.js";
import { unavailablePublishingAdapters } from "../src/publishing-browser.js";
import { createPublishingService } from "../src/service.js";

test("图库恢复后自动补图，按分类轮换，删除原文件不影响草稿副本", ({ onTestFinished }) => {
  vi.stubEnv("PRODUCT_MEDIA_DIR", "");
  const dir = mkdtempSync(join(tmpdir(), "pads-"));
  onTestFinished(() => { rmSync(dir, { recursive: true, force: true }); vi.unstubAllEnvs(); });
  const folder = join(dir, "images");
  libraryPath(dir, folder);
  const get = (draftId: string, choice?: string) => libraryPad(dir, {
    draftId, platform: "shein-us-marketplace", content: { sourceTitle: "女鞋过膝长靴" } as PlatformProductContent,
  }, choice);
  expect(get("one").error).toContain("长靴");
  const boots = join(folder, "长靴");
  mkdirSync(boots, { recursive: true });
  writeFileSync(join(boots, "bad.jpg"), "bad");
  writeFileSync(join(boots, "a.png"), createPng(1000, 1000));
  writeFileSync(join(boots, "b.png"), createPng(1200, 1200));
  const one = get("one").pad!;
  const two = get("two").pad!;
  expect(one.name).not.toBe(two.name);
  expect(get("one", "random").pad).toEqual(two);
  expect(get("one", one.name).pad).toEqual(one);
  rmSync(join(boots, one.name));
  expect(get("one").pad).toEqual(one);
  expect(readFileSync(one.assetRef).length).toBeGreaterThan(0);
  expect(() => get("two", "random")).toThrow("没有其他");
  expect(() => get("one", "../outside.png")).toThrow();
});

test("两个启用颜色分别置顶三张，超限图片直接丢弃不补回，缺失或错位的凭证不能提交", () => {
  const colors = ["red", "blue"];
  const { media, ids } = prepareLibraryMedia({
    variantAxes: [{ axisCode: "color" }],
    skus: colors.map(valueId => ({ enabled: true, selections: [{ axisCode: "color", valueId }] })),
    media: colors.flatMap(colorValueId => ["a", "b"].map(assetRef => ({ assetRef, colorValueId, sourceRole: "detail" }))),
  }, { assetRef: "same", width: 1200, height: 1200 }, 4);
  expect(ids).toHaveLength(6);
  expect(media.some(m => "restoreAfterPads" in m)).toBe(false);
  expect(media.filter(m => !String(m.sourceResourceId ?? "").startsWith("library:")).map(m => m.assetRef)).toEqual(["a", "a"]);
  const result = {
    state: "verified" as const, verified: true,
    firstListingPads: ids.map((resourceId, i) => ({ color: colors[Math.floor(i / 3)]!, resourceId, platformImageId: "/same" })),
    firstListingGalleries: colors.map(color => ({ color, platformImageIds: ["/same", "/same", "/same", "/a"] })),
  };
  expect(hasOrderedPadReceipts(ids, result)).toBe(true);
  result.firstListingGalleries[1]!.platformImageIds.reverse();
  expect(hasOrderedPadReceipts(ids, result)).toBe(false);
  result.firstListingPads.pop();
  expect(hasOrderedPadReceipts(ids, result)).toBe(false);
});

test("prepareLibraryMedia 计入 main/gallery 并按 64 位 SHA-256 去重后控制首次提交张数上限", () => {
  const dupHash = "609091699e4773d22b00a4fb88a1dc64b0d1e857b1fe5204ae42ccae780a3e91.jpg";
  const otherHashes = Array.from({ length: 8 }, (_, i) =>
    `${String(i).padStart(64, "a")}.jpg`,
  );
  const snapshot = {
    variantAxes: [{ axisCode: "color", platformAttributeId: "27" }],
    skus: [{ enabled: true, selections: [{ axisCode: "color", valueId: "c1" }] }],
    media: [
      { assetRef: `/root/skc/c1/images/${dupHash}`, colorValueId: "c1", sourceRole: "sku", sourceResourceId: "sku-1" },
      { assetRef: `/root/skc/unassigned/images/${otherHashes[0]}`, colorValueId: "c1", sourceRole: "main", sourceResourceId: "main-1" },
      { assetRef: `/root/skc/unassigned/images/${otherHashes[1]}`, colorValueId: "c1", sourceRole: "detail", sourceResourceId: "detail-1" },
      { assetRef: `/root/skc/unassigned/images/${otherHashes[2]}`, colorValueId: "c1", sourceRole: "detail", sourceResourceId: "detail-2" },
      { assetRef: `/root/skc/unassigned/images/${otherHashes[3]}`, colorValueId: "c1", sourceRole: "gallery", sourceResourceId: "gallery-1" },
      { assetRef: `/root/skc/unassigned/images/${otherHashes[4]}`, colorValueId: "c1", sourceRole: "gallery", sourceResourceId: "gallery-2" },
      { assetRef: `/root/skc/unassigned/images/${otherHashes[5]}`, colorValueId: "c1", sourceRole: "gallery", sourceResourceId: "gallery-3" },
      { assetRef: `/root/skc/unassigned/images/${otherHashes[6]}`, colorValueId: "c1", sourceRole: "gallery", sourceResourceId: "gallery-4" },
      { assetRef: `/root/skc/unassigned/images/${otherHashes[7]}`, colorValueId: "c1", sourceRole: "gallery", sourceResourceId: "gallery-5" },
      // 同图异路径重复，应被去重不计入总数
      { assetRef: `/root/skc/unassigned/images/${dupHash}`, colorValueId: "c1", sourceRole: "gallery", sourceResourceId: "gallery-dup" },
      // swatch/square 不计入主图/细节图上限
      { assetRef: "/root/square.jpg", colorValueId: "c1", sourceRole: "square", sourceResourceId: "sq-1" },
    ],
  } as PlatformProductContent;
  const { media, ids } = prepareLibraryMedia(snapshot, { assetRef: "/tmp/pad.png", width: 1200, height: 1200 }, 11);
  expect(ids).toHaveLength(3);
  const nonSquareGallery = media.filter((m) => m.sourceRole !== "square");
  expect(nonSquareGallery).toHaveLength(11);
  expect(media.some((m) => "restoreAfterPads" in m)).toBe(false);
  expect(media.some((m) => m.sourceResourceId === "gallery-5")).toBe(false);
  expect(media.some((m) => m.sourceResourceId === "gallery-dup")).toBe(false);

  const fourteenUnique = Array.from({ length: 14 }, (_, i) => ({
    assetRef: `/root/skc/c1/images/${String(i + 1).padStart(64, "b")}.jpg`,
    colorValueId: "c1",
    sourceRole: i === 0 ? "sku" : "detail",
    sourceResourceId: `u-${i + 1}`,
  }));
  const trimmedResult = prepareLibraryMedia({
    variantAxes: [{ axisCode: "color", platformAttributeId: "27" }],
    skus: [{ enabled: true, selections: [{ axisCode: "color", valueId: "c1" }] }],
    media: fourteenUnique,
  }, { assetRef: "/tmp/pad.png", width: 1200, height: 1200 }, 11);
  expect(trimmedResult.ids).toHaveLength(3);
  expect(trimmedResult.media).toHaveLength(11);
});

test("支持通过 PUBLISHING_PAD_LIBRARY_DIR 与 HTTP 接口上传垫图并被草稿直接读取", async ({ onTestFinished }) => {
  const dir = mkdtempSync(join(tmpdir(), "pads-http-"));
  const customPadDir = join(dir, "server-pad-library");
  vi.stubEnv("PRODUCT_MEDIA_DIR", "");
  vi.stubEnv("PUBLISHING_PAD_LIBRARY_DIR", customPadDir);
  const service = await createPublishingService({
    dataDir: dir,
    token: "pub-secret",
    adapters: unavailablePublishingAdapters(),
  });
  const baseUrl = await listen(service.server);
  onTestFinished(async () => {
    await close(service.server);
    await service.close();
    rmSync(dir, { recursive: true, force: true });
    vi.unstubAllEnvs();
  });

  expect(libraryPath(dir)).toBe(customPadDir);
  expect(() => uploadPadImage(dir, {
    category: "不存在分类",
    filename: "bad.png",
    bytes: createPng(1000, 1000),
  })).toThrow(/不支持的垫图分类/);

  const uploadRes = await fetch(`${baseUrl}/v1/pad-library/upload`, {
    method: "POST",
    headers: {
      authorization: "Bearer pub-secret",
      "content-type": "application/json",
    },
    body: JSON.stringify({
      category: "凉鞋",
      filename: "../sandal-pad.png",
      base64: Buffer.from(createPng(1024, 1024)).toString("base64"),
    }),
  });
  expect(uploadRes.status).toBe(201);
  expect(await uploadRes.json()).toMatchObject({
    category: "凉鞋",
    name: "sandal-pad.png",
    width: 1024,
    height: 1024,
    mimeType: "image/png",
  });

  const picked = libraryPad(dir, {
    draftId: "draft-sandal-1",
    platform: "shein-us-marketplace",
    content: { sourceTitle: "夏季凉鞋" } as PlatformProductContent,
  });
  expect(picked.category).toBe("凉鞋");
  expect(picked.pad?.name).toBe("sandal-pad.png");
});
