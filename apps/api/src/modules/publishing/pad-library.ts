import { createHash, randomInt, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, isAbsolute, join } from "node:path";
import { inspectImage, productMediaDir } from "../collection/media-helpers.js";
import type { PlatformDraftRecord } from "./platform-products.js";
import { PublishingRequestError } from "./target-store.js";

const types: [string, RegExp][] = [
  ["西部靴", /西部|牛仔靴|cowboy|western/i],
  ["长靴", /长筒|长靴|过膝|高筒|及膝|knee|thigh/i],
  ["短靴", /靴|boot/i], ["运动鞋", /运动|跑鞋|板鞋|老爹|休闲鞋|sneaker|trainer/i],
  ["拖鞋与穆勒鞋", /拖鞋|凉拖|半拖|穆勒|mule|slide|slipper/i],
  ["凉鞋", /凉鞋|sandal/i], ["乐福鞋与牛津鞋", /乐福|牛津|loafer|oxford/i],
  ["高跟鞋", /高跟|细跟|粗跟|pump|heel/i], ["平底单鞋", /平底|单鞋|芭蕾|flat/i],
  ["通用", /通用/],
];
export const padCategories = types.map(([name]) => name);
const root = (dir: string) => join(productMediaDir(dir, "publishing"), "pad-library");
function save(file: string, value: unknown) {
  const tmp = file + randomUUID();
  writeFileSync(tmp, JSON.stringify(value));
  renameSync(tmp, file);
}
export function libraryPath(dir: string, path?: string): string {
  const file = join(root(dir), "folder.json");
  if (path !== undefined) {
    if (!isAbsolute(path)) throw new PublishingRequestError("invalid_request", "请输入绝对路径。", 400);
    mkdirSync(root(dir), { recursive: true });
    save(file, path);
  }
  if (existsSync(file)) return JSON.parse(readFileSync(file, "utf8"));
  const configured = process.env.PUBLISHING_PAD_LIBRARY_DIR?.trim();
  return configured || join(homedir(), "Documents/images/垫图库");
}

export function uploadPadImage(
  dir: string,
  input: { category: string; filename: string; bytes: Uint8Array },
) {
  const category = input.category.trim();
  if (!padCategories.includes(category)) {
    throw new PublishingRequestError("invalid_request", `不支持的垫图分类：${category}`, 400);
  }
  let info: { width: number; height: number; mimeType: string };
  try {
    info = inspectImage(input.bytes);
  } catch {
    throw new PublishingRequestError("invalid_request", "请上传有效的 PNG/JPG/WebP 垫图文件。", 400);
  }
  const safeName = basename(input.filename.trim());
  if (!safeName || !/\.(png|jpe?g|webp)$/i.test(safeName)) {
    throw new PublishingRequestError("invalid_request", "垫图文件名必须以 .png/.jpg/.jpeg/.webp 结尾。", 400);
  }
  const targetDir = join(libraryPath(dir), category);
  mkdirSync(targetDir, { recursive: true });
  const targetFile = join(targetDir, safeName);
  const tmp = `${targetFile}.${randomUUID()}.tmp`;
  writeFileSync(tmp, input.bytes);
  renameSync(tmp, targetFile);
  return { category, name: safeName, ...info };
}

type Pad = { category: string; name: string; assetRef: string; width: number; height: number; mimeType: string };
type Draft = Pick<PlatformDraftRecord, "draftId" | "content" | "platform"> & { sourceCategory?: string | undefined };
function files(folder: string) {
  try {
    return readdirSync(folder, { withFileTypes: true }).filter(f => f.isFile() && /\.(png|jpe?g|webp)$/i.test(f.name)).map(f => f.name);
  } catch { return []; }
}
function mainImageFallbackPad(draft: Draft, category: string): Pad | undefined {
  const media = (draft.content.media ?? []).filter(
    (item) => item.assetRef && !item.sourceResourceId?.includes(":pad-") && existsSync(item.assetRef),
  );
  const rank = (item: (typeof media)[number]): number => {
    if (item.colorValueId && item.sourceRole === "main") return 0;
    if (item.colorValueId && item.sourceRole === "sku") return 1;
    if (item.colorValueId) return 2;
    if (item.sourceRole === "main") return 3;
    return 4;
  };
  const candidates = [...media].sort((left, right) => rank(left) - rank(right));
  for (const item of candidates) {
    try {
      const bytes = readFileSync(item.assetRef);
      const info = inspectImage(bytes);
      return {
        category,
        name: "商品主图（自动回退）",
        assetRef: item.assetRef,
        ...info,
      };
    } catch {
      continue;
    }
  }
  return undefined;
}

export function libraryPad(dir: string, draft: Draft, choice?: string, selectedCategory?: string) {
  if (draft.platform !== "shein-us-marketplace" || draft.content.firstListingPadResourceIds?.length) return {};
  const base = root(dir);
  const folder = libraryPath(dir);
  const currentFile = join(base, createHash("sha256").update(draft.draftId).digest("hex") + ".json");
  const current: Pad | undefined = existsSync(currentFile) ? JSON.parse(readFileSync(currentFile, "utf8")) : undefined;
  const content = draft.content;
  const candidate = content.categoryResolution?.candidates.find(c => c.categoryId === content.categoryId);
  const match = (s: string) => types.find(([, re]) => re.test(s))?.[0];
  const categories = types.map(([name]) => name);
  const suggested = match(candidate?.label ?? "") ?? match(draft.sourceCategory ?? "") ?? match(content.sourceTitle) ?? match(content.title.value) ?? "通用";
  const manual = selectedCategory && categories.includes(selectedCategory);
  let category = manual ? selectedCategory : current?.category ?? suggested;
  let options = files(join(folder, category));
  if (!options.length && !manual && !current && category !== "通用") {
    const fallback = files(join(folder, "通用"));
    if (fallback.length) { category = "通用"; options = fallback; }
  }
  if (current && !choice && existsSync(current.assetRef)) return { pad: current, options, category, categories };
  if (selectedCategory && !choice) {
    const fallbackPad = !options.length ? mainImageFallbackPad(draft, category) : undefined;
    return fallbackPad ? { pad: fallbackPad, category, categories, options } : { category, categories, options };
  }
  mkdirSync(base, { recursive: true });
  const round = join(base, category + ".json");
  let used: string[] = existsSync(round) ? JSON.parse(readFileSync(round, "utf8")) : [];
  const available = options.filter(name => name !== current?.name || category !== current?.category || !choice);
  if (choice && choice !== "random" && !options.includes(choice)) throw new PublishingRequestError("invalid_request", "图片已不存在。", 409);
  const pool = choice && choice !== "random" ? [choice] : available;
  while (pool.length) {
    let next = pool.filter(name => !used.includes(name));
    if (!next.length) { next = pool; used = []; }
    const name = next[randomInt(next.length)]!;
    pool.splice(pool.indexOf(name), 1);
    let bytes, info;
    try {
      bytes = readFileSync(join(folder, category, name));
      info = inspectImage(bytes);
    } catch { continue; }
    const hash = createHash("sha256").update(bytes).digest("hex");
    const assetRef = join(base, hash + "." + info.mimeType.split("/")[1]);
    if (choice === "random" && current?.assetRef === assetRef) continue;
    if (!existsSync(assetRef)) writeFileSync(assetRef, bytes);
    const pad = { category, name, assetRef, ...info };
    save(currentFile, pad);
    save(round, [...new Set([...used, name])]);
    return { pad, options, category, categories };
  }
  if (choice) throw new PublishingRequestError("pad_unavailable", "没有其他可用垫图。", 409);
  const fallbackPad = mainImageFallbackPad(draft, category);
  if (fallbackPad) return { pad: fallbackPad, options, category, categories };
  return { category, categories, options, error: `垫图库「${category}」没有可用图片，请检查文件夹或补充图片。` };
}
